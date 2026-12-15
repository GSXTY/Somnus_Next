"""Native ASGI workspace host; no legacy HTTP listener or reverse proxy."""
from contextlib import asynccontextmanager
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

import anyio
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from app_version import APP_ID, APP_VERSION
from agent_core.analytics import dashboard as user_dashboard
from agent_core.workbench import dashboard as workbench_dashboard, user_detail
from ai_assistant.service import AssistantService
from ai_assistant.web_data_mcp import data_mcp_inventory
from mcp_connectors.asgi import create_router as create_mcp_router
from mcp_connectors.registry import Registry as McpRegistry
from server.paths import ROOT, default_data_dir
from server.remote_data import RemoteData

ASSETS = Path(getattr(sys, '_MEIPASS', ROOT))


class SameOriginWrites:
    """Reject browser cross-origin writes without permissive CORS."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and scope['method'] in ('POST', 'PUT', 'PATCH', 'DELETE'):
            headers = dict(scope['headers'])
            origin = headers.get(b'origin')
            if origin:
                try:
                    parsed = urlsplit(origin.decode('ascii'))
                    host = headers.get(b'host', b'').decode('ascii')
                    permitted = (parsed.scheme in ('http', 'https') and parsed.netloc.lower() == host.lower()
                                 and parsed.scheme == scope.get('scheme', 'http')
                                 and not parsed.username and not parsed.password
                                 and parsed.path in ('', '/') and not parsed.query and not parsed.fragment)
                except (UnicodeError, ValueError):
                    permitted = False
                if not permitted:
                    await JSONResponse({'error': '不允许跨站写入请求。'}, status_code=403)(scope, receive, send)
                    return
        await self.app(scope, receive, send)


def _query(request):
    return {key: request.query_params.getlist(key) for key in request.query_params}


async def _json_body(request):
    try:
        payload = await request.json()
    except Exception:
        return None
    return payload if isinstance(payload, dict) else None


def mount_plugin_pages(app):
    """Expose plugins that ship a web/index.html at /module/<key>/."""
    from fastapi.staticfiles import StaticFiles
    from plugins import loader

    mounted_paths = set()
    for plugin in loader.discover()['plugins']:
        key = plugin['key']
        if not plugin.get('has_ui') or not isinstance(key, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', key):
            continue
        folder = loader.PLUGIN_DIR / key / 'web'
        if folder.is_dir():
            path = f'/module/{key}'
            app.mount(path, StaticFiles(directory=str(folder), html=True),
                      name=f'module-{key}')
            mounted_paths.add(f'{path}/')
    return mounted_paths


def create_app(data_dir=None, initial_file=None, session_mode=None, *, mcp_management=None, managed_desktop=False):
    """Application factory for ``uvicorn server.app:create_app --factory``.

    The external Detector job registry is process local and uses one Uvicorn worker.
    """
    workers = os.getenv('WEB_CONCURRENCY', '1')
    if workers not in ('', '1'):
        raise RuntimeError('当前数据分析适配层仅支持单 worker；请将 WEB_CONCURRENCY 设为 1。')
    session_mode = session_mode or os.getenv('AI_AGENT_SESSION_MODE', 'isolated')
    if session_mode not in ('isolated', 'shared'):
        raise ValueError('session_mode 必须为 isolated 或 shared。')
    folder = Path(data_dir).expanduser().resolve() if data_dir else default_data_dir()
    folder.mkdir(parents=True, exist_ok=True)

    def stop_services(app):
        if app.state.mcp_registry:
            app.state.mcp_registry.close()
        deep_service = getattr(app.state, 'deep_analysis_service', None)
        if deep_service:
            try:
                deep_service.close()
            except Exception:
                # Other service cleanup must still run if executor cleanup fails.
                pass
        if getattr(app.state, 'assistant_contexts', None):
            app.state.assistant_contexts.close()
        service = app.state.assistant_service
        if service:
            with service.lock:
                ids = list(service.active)
            for cid in ids:
                try:
                    service.cancel(cid)
                except Exception:
                    pass

    remote_data = RemoteData.from_env()
    report_presence = (managed_desktop and sys.platform == 'win32' and session_mode == 'shared'
                       and remote_data.mode == 'remote' and os.getenv('SHARE_MODE', '').strip() != '1')

    async def report_authenticated_presence():
        while remote_data.mode == 'remote':
            gate = getattr(app.state, 'desktop_login_gate', None)
            if gate is None or (await anyio.to_thread.run_sync(gate.status))['authenticated']:
                await anyio.to_thread.run_sync(remote_data._send_presence, APP_VERSION, abandon_on_cancel=True)
            await anyio.sleep(60)

    @asynccontextmanager
    async def lifespan(app):
        try:
            if report_presence:
                async with anyio.create_task_group() as tasks:
                    tasks.start_soon(report_authenticated_presence)
                    try:
                        yield
                    finally:
                        tasks.cancel_scope.cancel()
            else:
                yield
        finally:
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(stop_services, app)

    app = FastAPI(title='Somnus', version=APP_VERSION, lifespan=lifespan,
                  description='工作台、AI 会话和记录分析的统一服务。当前数据库未连接，检测适配层仅支持单进程。')
    app.state.data_dir = folder
    app.state.analytics_repository = None
    app.state.remote_data = remote_data
    app.state.session_mode = session_mode
    local_windows_desktop = (managed_desktop and sys.platform == 'win32' and session_mode == 'shared'
                             and os.getenv('SHARE_MODE', '').strip() != '1')
    app.state.business_connection_enabled = local_windows_desktop
    if local_windows_desktop:
        from server.business_connection import BusinessConnection
        from server.business_defaults import BusinessDefaults
        app.state.business_connection = BusinessConnection(folder, defaults=BusinessDefaults())
        from server.desktop_login import DesktopLogin, DesktopLoginMiddleware
        from ai_assistant.project_access import DesktopAccess
        app.state.desktop_access = DesktopAccess()
        app.state.desktop_login_gate = DesktopLogin(app.state.business_connection)
        app.add_middleware(DesktopLoginMiddleware, gate=app.state.desktop_login_gate,
                           allowed=app.state.desktop_access.allowed)
        from server.remote_data import AccountSqlRemoteData,SqlRoutedRemoteData
        remote_data=SqlRoutedRemoteData(remote_data,AccountSqlRemoteData(app.state.business_connection,app.state.desktop_login_gate))
        app.state.remote_data=remote_data
    if mcp_management is None:
        mcp_management = session_mode == 'shared'
    app.state.mcp_registry = McpRegistry(
        folder, desktop_builtin=local_windows_desktop,
        data_builtins=data_mcp_inventory(remote_data, probe=False) if local_windows_desktop else None,
        data_inventory=(lambda: data_mcp_inventory(remote_data)) if local_windows_desktop else None,
    ) if mcp_management else None
    app.include_router(create_mcp_router())
    app.state.assistant_service = None
    if session_mode == 'shared':
        try:
            app.state.assistant_service = AssistantService(folder / 'assistant.sqlite3')
        except Exception:
            app.state.assistant_service = None
    else:
        from server.sessions import AssistantContexts, AssistantContextMiddleware
        contexts = AssistantContexts(folder)
        app.state.assistant_contexts = contexts
        app.state.assistant_service_for_request = contexts.service_for
        app.add_middleware(AssistantContextMiddleware, contexts=contexts)
    app.add_middleware(SameOriginWrites)


    def share_mode():
        return os.getenv('SHARE_MODE', '').strip() == '1'

    def share_denied():
        return JSONResponse({'error': {'code': 'share_mode', 'message': '当前为对外演示模式，真实数据查询已关闭。'}}, status_code=403)

    async def selected_source(attribute):
        # Account-routed properties read configuration under a connection lock.
        # Resolve them off-loop; the selected relay itself remains asynchronous.
        return await anyio.to_thread.run_sync(lambda: getattr(remote_data, attribute, remote_data))

    @app.get('/api/remote-data/status', tags=['运行状态'])
    def remote_data_status():
        status = {'mode': 'local', 'url': None} if share_mode() else remote_data.status()
        return JSONResponse(status, headers={'Cache-Control': 'no-store'})

    @app.get('/api/health', tags=['运行状态'])
    async def health():
        return dict(app_id=APP_ID, app_version=APP_VERSION, framework='fastapi',
                    entrypoints=dict(workbench='/', detector_api='/api/expert/runs'),
                    runtime=dict(workers=1, session_mode=session_mode,
                                 authentication=False, database_connected=False,
                                 assistant_scope='browser_session' if session_mode == 'isolated' else 'local_shared'))

    @app.get('/api/plugins', tags=['运行状态'])
    def plugins():
        from plugins import loader
        info = loader.discover(force=True)
        plugins = [dict(plugin, workspace_entries=[
            entry for entry in plugin['workspace_entries'] if entry['path'] in workspace_paths
        ]) for plugin in info['plugins']]
        return dict(plugins=plugins, errors=info['errors'],
                    tools=[spec['function']['name'] for spec in info['specs']])

    @app.get('/api/workbench', tags=['工作台'])
    async def workbench(request: Request):
        if share_mode() and _query(request).get('source', ['demo'])[0] == 'live':
            return share_denied()
        dashboard_remote=await selected_source('dashboard_remote_data')
        if not share_mode() and dashboard_remote.mode != 'local':
            return await dashboard_remote.relay(request)
        try:
            return await anyio.to_thread.run_sync(workbench_dashboard, _query(request))
        except ValueError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.get('/api/workbench/users/{user_id}', tags=['工作台'])
    async def workbench_user(user_id: str, request: Request):
        if share_mode() and _query(request).get('source', ['demo'])[0] == 'live':
            return share_denied()
        if not share_mode() and remote_data.mode != 'local':
            return await remote_data.relay(request)
        try:
            return await anyio.to_thread.run_sync(user_detail, user_id, _query(request))
        except LookupError as exc:
            return JSONResponse({'error': str(exc)}, status_code=404)
        except ValueError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.get('/api/dashboard', tags=['统计'])
    def dashboard(request: Request):
        try:
            return user_dashboard(_query(request), app.state.analytics_repository)
        except ValueError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.get('/api/sql/schema', tags=['数据查询'])
    async def sql_schema(request: Request):
        if share_mode():
            return share_denied()
        sql_remote=await selected_source('sql_remote_data')
        if sql_remote.mode != 'local':
            return await sql_remote.relay(request)
        from agent_core.sql_access import SqlAccessError, SqlSettings, schema as read_schema
        try:
            settings = SqlSettings.from_env()
            return dict(database=settings.description, driver=settings.driver,
                        max_rows=settings.max_rows, tables=await anyio.to_thread.run_sync(read_schema, settings))
        except SqlAccessError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.post('/api/sql/query', tags=['数据查询'])
    async def sql_query(request: Request):
        if share_mode():
            return share_denied()
        sql_remote=await selected_source('sql_remote_data')
        if sql_remote.mode != 'local':
            return await sql_remote.relay(request)
        from agent_core.sql_access import SqlAccessError, SqlSettings, run
        body = await _json_body(request)
        if body is None:
            return JSONResponse({'error': '请求体必须是 JSON。'}, status_code=400)
        try:
            return await anyio.to_thread.run_sync(
                lambda: run(str(body.get('sql') or ''), SqlSettings.from_env()))
        except SqlAccessError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.post('/api/sql/ask', tags=['数据查询'])
    async def sql_ask(request: Request):
        if share_mode():
            return share_denied()
        sql_remote=await selected_source('sql_remote_data')
        if sql_remote.mode != 'local':
            return await sql_remote.relay(request)
        from agent_core.sql_access import SqlAccessError
        from agent_core.sql_agent import ask
        body = await _json_body(request)
        if body is None:
            return JSONResponse({'error': '请求体必须是 JSON。'}, status_code=400)
        try:
            return await anyio.to_thread.run_sync(ask, str(body.get('question') or ''))
        except SqlAccessError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.post('/api/sql/propose')
    async def sql_propose(request:Request):
        if share_mode():return share_denied()
        sql_remote=await selected_source('sql_remote_data')
        if sql_remote.mode!='local':return await sql_remote.relay(request)
        return JSONResponse({'error':'本机未启用独立 SQL 建议接口。'},status_code=404)

    def expert_account_binding(request):
        gate = getattr(request.app.state, 'desktop_login_gate', None)
        if gate is None:
            return None
        status = gate.status()
        if not status.get('authenticated') or not status.get('account_scope'):
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail='请先验证业务账号。')
        return (status['account_scope'], status.get('instance_id'), status.get('generation'))

    def check_expert_binding(request, binding):
        if expert_account_binding(request) != binding:
            from fastapi import HTTPException
            raise HTTPException(status_code=409, detail='账号状态已变化，请重新读取。')

    async def expert_operation(request, binding, method, *args):
        from server import expert_runs
        scope = binding[0] if binding else None
        def work():
            check_expert_binding(request, binding)
            value = getattr(expert_runs.for_account(scope), method)(*args)
            # Encode large evidence DTOs off-loop too. Accepted starts are never
            # retried or rolled back if authorization changes while they finish.
            return value if method == 'report_file' else JSONResponse(
                {'events': value} if method == 'events' else value)
        result = await anyio.to_thread.run_sync(work)
        check_expert_binding(request, binding)
        return result

    class BoundExpertReport(FileResponse):
        async def __call__(self, scope, receive, send):
            async def checked_send(message):
                if message['type'] == 'http.response.start':
                    check_expert_binding(self.bound_request, self.binding)
                await send(message)
            await super().__call__(scope, receive, checked_send)

    @app.post('/api/expert/runs', tags=['专家检测'])
    async def expert_start(request: Request):
        """启动一次 Detector V31 审核（子进程），立即返回任务标识。"""
        if share_mode():
            return share_denied()
        from server import expert_runs
        binding = expert_account_binding(request)
        from urllib.parse import unquote
        raw = await request.body()
        if not raw:
            return JSONResponse({'error': '请求体为空：请把 CSV 原始字节放在 body 里。'}, status_code=400)
        filename = unquote(request.headers.get('x-filename', 'recording.csv'))
        mode = (request.headers.get('x-mode') or 'light').strip().lower()
        try:
            return await expert_operation(request, binding, 'start', raw, filename, mode)
        except ValueError as exc:
            return JSONResponse({'error': str(exc)}, status_code=400)

    @app.get('/api/expert/runs/{run_id}', tags=['专家检测'])
    async def expert_status(run_id: str, request: Request):
        from server import expert_runs
        binding = expert_account_binding(request)
        try:
            return await expert_operation(request, binding, 'summary', run_id)
        except KeyError:
            return JSONResponse({'error': '任务不存在'}, status_code=404)

    @app.get('/api/expert/runs/{run_id}/events', tags=['专家检测'])
    async def expert_events(run_id: str, request: Request):
        from server import expert_runs
        binding = expert_account_binding(request)
        try:
            return await expert_operation(request, binding, 'events', run_id)
        except KeyError:
            return JSONResponse({'error': '任务不存在'}, status_code=404)

    @app.get('/api/expert/runs/{run_id}/analysis', tags=['专家检测'])
    async def expert_analysis(run_id: str, request: Request):
        """Detector 的结构化结果：呼吸周期、峰值、包络、事件与准入漏斗。"""
        from server import expert_runs
        binding = expert_account_binding(request)
        try:
            return await expert_operation(request, binding, 'analysis', run_id)
        except KeyError:
            return JSONResponse({'error': '任务不存在或还没有报告'}, status_code=404)
        except ValueError as exc:
            return JSONResponse({'error': str(exc)}, status_code=422)

    @app.get('/api/expert/runs/{run_id}/report', tags=['专家检测'])
    async def expert_report(run_id: str, request: Request, name: str = 'comparison.html'):
        from server import expert_runs
        binding = expert_account_binding(request)
        try:
            path, media = await expert_operation(request, binding, 'report_file', run_id, name)
        except KeyError:
            return JSONResponse({'error': '报告不存在'}, status_code=404)
        response = BoundExpertReport(path, media_type=media, filename=None)
        response.bound_request, response.binding = request, binding
        return response

    from ai_assistant.asgi import create_router
    from ai_assistant.project_access import DesktopAccess
    # Built once, before the desktop login middleware: the middleware needs the same
    # native capability the routers use, and the constructor is what reads the token.
    desktop_access = getattr(app.state, 'desktop_access', None) or DesktopAccess()
    app.state.desktop_access = desktop_access
    app.include_router(create_router(desktop=desktop_access))
    if local_windows_desktop:
        from server.desktop_login import create_router as create_desktop_login_router
        app.include_router(create_desktop_login_router(desktop_access.allowed))
        from server.team_feedback import create_router as create_team_feedback_router
        app.include_router(create_team_feedback_router(desktop_access.allowed))
        from server.app_feedback_proxy import create_router as create_app_feedback_router
        app.include_router(create_app_feedback_router(desktop_access.allowed))
    from deep_analysis.service import DeepAnalysisService
    from deep_analysis.config import Config as DeepAnalysisConfig
    from deep_analysis.asgi import create_router as create_deep_analysis_router
    app.state.deep_analysis_service = None
    if remote_data.mode == 'local':
        try:
            app.state.deep_analysis_service = DeepAnalysisService(folder / 'deep_analysis', config=DeepAnalysisConfig())
        except Exception:
            # A separate trial's invalid config/storage must not stop existing tools.
            pass
    from ai_assistant.deep_tools import register as register_chat_tools
    register_chat_tools(app.state.deep_analysis_service)
    async def relay_deep_analysis(request):
        if share_mode():
            return remote_data.error('当前为对外演示模式，远程深度分析已关闭。', 403, deep=True)
        return await remote_data.relay(request)

    app.include_router(create_deep_analysis_router(relay=relay_deep_analysis if remote_data.mode != 'local' else None))
    page = ASSETS / 'page_design'

    def file(path, media_type=None):
        if not path.is_file():
            return JSONResponse({'error': '资源不存在。'}, status_code=404)
        return FileResponse(path, media_type=media_type, headers={'Cache-Control': 'no-store'})

    @app.get('/', include_in_schema=False)
    @app.get('/dashboard', include_in_schema=False)
    def home():
        built = page / 'web' / 'index.html'
        return file(built if built.is_file() else page / 'dashboard.html', 'text/html')

    @app.get('/legacy-overview', include_in_schema=False)
    def legacy():
        return file(page / 'dashboard.html', 'text/html')

    @app.get('/events', include_in_schema=False)
    @app.get('/index.html', include_in_schema=False)
    def retired_viewer():
        return PlainTextResponse('此入口已退役。请在 Somnus 的工具中打开“波形分析（Detector）”。', status_code=410)

    static = {'/dashboard.js': (page / 'dashboard.js', 'text/javascript'),
              '/dashboard.css': (page / 'dashboard.css', 'text/css'),
              '/ui/bootstrap.min.css': (page / 'vendor/bootstrap.min.css', 'text/css')}
    for route, (path, media_type) in static.items():
        def make_file_handler(path, media_type):
            def asset():
                return file(path, media_type)
            return asset
        app.add_api_route(route, make_file_handler(path, media_type), methods=['GET'], include_in_schema=False)
    web = page / 'web'
    if web.is_dir():
        app.mount('/workbench-assets', StaticFiles(directory=web), name='workbench-assets')
    workspace_paths = mount_plugin_pages(app)
    return app
