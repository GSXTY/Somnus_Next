"""Server-only configuration/CLI. No implicit local .env or desktop session."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
from agent_core.sql_access import SqlSettings
from .store import PipelineStore,PipelineError,safe_path
from .service import PipelineService
from .sync import SourceReader
from .classification import ServerClassifier

DEFAULT_DB='/var/lib/somnus-gateway/app-feedback-pipeline.sqlite3'

def enabled():return os.getenv('DATA_AGENT_GATEWAY_APP_FEEDBACK_PIPELINE_ENABLED','0')=='1'
def absolute_path(value):
    path=Path(value).expanduser()
    if not path.is_absolute():raise PipelineError('absolute_server_path_required',503)
    return safe_path(path)
def database_path():return absolute_path(os.getenv('DATA_AGENT_GATEWAY_APP_FEEDBACK_PIPELINE_DB',DEFAULT_DB))
def configured_ai(accounts):
    from data_gateway.feedback_ai import FeedbackAI
    config=os.getenv('DATA_AGENT_GATEWAY_FEEDBACK_AI_CONFIG','').strip()
    if not config:return None
    return FeedbackAI(accounts,absolute_path(config),absolute_path(os.getenv('DATA_AGENT_GATEWAY_FEEDBACK_AI_STATE','/var/lib/somnus-gateway/feedback-ai-state.json')))
def create_service(accounts,settings=None,*,bootstrap_handling=False):
    if accounts is None:raise PipelineError('accounts_not_configured',503)
    settings=settings or SqlSettings.from_env()
    if not os.getenv('ANALYTICS_DB_URL','').strip():raise PipelineError('source_not_configured',503)
    database=database_path()
    legacy=os.getenv('DATA_AGENT_GATEWAY_FEEDBACK_DB','').strip()
    if database==Path(accounts.database).absolute() or legacy and database==absolute_path(legacy):raise PipelineError('pipeline_requires_dedicated_database',503)
    from .handling import handling_database_path,HandlingStore
    handling_path=safe_path(handling_database_path(database))
    forbidden=[database,Path(accounts.database).absolute()]+([absolute_path(legacy)] if legacy else [])
    if any(handling_path.resolve()==path.resolve() for path in forbidden):raise PipelineError('handling_requires_dedicated_database',503)
    store=PipelineStore(database)
    handling_store=HandlingStore(handling_path,clock=store.clock) if bootstrap_handling else None
    managed=configured_ai(accounts)
    return PipelineService(store,accounts,SourceReader(settings),ServerClassifier(managed),handling_store)

def check():
    """Read-only local preflight. No database creation or provider request."""
    settings=SqlSettings.from_env();db=database_path();ready=bool(os.getenv('ANALYTICS_DB_URL','').strip()) and settings.driver in ('mysql','sqlite') and (not settings.allowed_tables or 'user_feedback' in settings.allowed_tables)
    ai=False;code=None;profile_public=None;output_limit=None;json_mode=None
    try:
        from types import SimpleNamespace
        model=configured_ai(SimpleNamespace())
        if model is not None:
            if not all(hasattr(model,name) for name in ('weekly_profile','public','_opener')):raise PipelineError('ai_incompatible_version',503)
            profile=model.weekly_profile();ai=True
            profile_public={key:model.public(profile).get(key) for key in ('id','label','model','vision')}
            output_limit=profile.get('max_tokens');json_mode=profile.get('json_mode',False)
    except Exception:code='ai_configuration_unavailable'
    version=None
    if db.exists():
        from contextlib import closing
        with closing(sqlite3.connect(db.as_uri()+'?mode=ro',uri=True)) as connection:version=connection.execute('PRAGMA user_version').fetchone()[0]
        if version!=1:raise PipelineError('invalid_pipeline_database',503)
    from .handling import handling_database_path
    handling_path=safe_path(handling_database_path(db));handling_version=None
    forbidden=[db]
    for name in ('DATA_AGENT_GATEWAY_ACCOUNTS_DB','DATA_AGENT_GATEWAY_FEEDBACK_DB'):
        if os.getenv(name,'').strip():forbidden.append(absolute_path(os.getenv(name)))
    if any(handling_path.resolve()==path.resolve() for path in forbidden):raise PipelineError('handling_requires_dedicated_database',503)
    if handling_path.exists():
        from contextlib import closing
        with closing(sqlite3.connect(handling_path.as_uri()+'?mode=ro',uri=True)) as connection:
            handling_version=connection.execute('PRAGMA user_version').fetchone()[0]
            tables={row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        if handling_version!=1 or tables!={'handling_current','handling_events'}:raise PipelineError('invalid_handling_database',503)
    return dict(enabled=enabled(),scope_from='2026-11-01',source_configured=ready,pipeline_storage_exists=db.exists(),schema_version=version,ai_configured=ai,ai_error_code=code,ai_profile=profile_public,ai_output_token_limit=output_limit,ai_json_mode=json_mode,parser_version='app-parser-r3',handling_storage_exists=handling_path.exists(),handling_schema_version=handling_version,attachments='awaiting_configuration')

def main(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument('--config',required=True,type=Path);parser.add_argument('action',choices=('check','status','run-once','translate-enqueue','translate-run-once','translate-status'))
    parser.add_argument('--limit',type=int);parser.add_argument('--budget',type=int);parser.add_argument('--scan-offset',type=int)
    args=parser.parse_args(argv)
    if args.action=='translate-enqueue':
        if args.limit is None or args.budget is None:parser.error('Translation enqueue requires explicit --limit and absolute --budget')
    elif args.limit is not None or args.budget is not None or args.scan_offset is not None:parser.error('Budget flags apply only to translate-enqueue')
    from server.cli import load_env
    if not load_env(args.config.expanduser().resolve()):parser.error('Explicit existing server config required')
    try:
        if args.action=='check':result=check()
        elif args.action in ('status','translate-status'):
            db=database_path()
            if not db.exists():result=dict(state='not_started',scope_from='2026-11-01')
            else:
                store=PipelineStore.__new__(PipelineStore);store.database=db;store.clock=__import__('time').time
                service=PipelineService(store,None)
                if args.action=='translate-status':
                    from . import translation
                    result=translation.status(service)
                else:
                    view=service.overview();result={key:view[key] for key in ('schema_version','scope','counts','coverage','service','workflow_version','handling_supported')}
                    result['handling']={key:value for key,value in view['handling'].items() if key!='top_pending'}
        else:
            if not enabled():raise PipelineError('pipeline_not_enabled',503)
            from data_gateway.accounts import Accounts
            path=os.getenv('DATA_AGENT_GATEWAY_ACCOUNTS_DB','').strip()
            if not path or not Path(path).is_file():raise PipelineError('accounts_not_configured',503)
            service=create_service(Accounts(absolute_path(path)),bootstrap_handling=False)
            if args.action=='run-once':
                from .translation import scheduled_run_once
                result=scheduled_run_once(service)
            else:
                from . import translation
                result=translation.enqueue(service,limit=args.limit,budget=args.budget,scan_offset=args.scan_offset or 0) if args.action=='translate-enqueue' else translation.run_once(service) if args.action=='translate-run-once' else translation.status(service)
        print(json.dumps(result,ensure_ascii=True))
    except Exception as error:
        code=error.code if isinstance(error,PipelineError) else 'pipeline_operation_failed'
        print(json.dumps({'state':'failed','error_code':code}));raise SystemExit(1) from None
if __name__=='__main__':main()
