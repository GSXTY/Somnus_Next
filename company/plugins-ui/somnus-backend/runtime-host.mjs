/** Runtime composition belongs below this product plugin, never a persisted Loader entry. */
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveRuntime } from './runtime-tools.mjs';
const canWrite = request => { if (request.headers['sec-fetch-site'] === 'cross-site')
    return false; const origin = request.headers.origin; if (!origin || origin === 'dsh-app://app')
    return true; try {
    return new URL(origin).origin === `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
}
catch {
    return false;
} };
export function installLiveRuntime(ctx, { home, readGate }) {
    let runtime;
    const snapshot = () => runtime?.snapshot() ?? { phase: 'connecting', accountKey: '', revision: 0, unavailable: [] };
    ctx.inject(['loader', 'tools', 'attachments', 'systemPrompt'], scope => {
        scope.effect(async () => {
            // The official manager lives in a private service scope; other MCP managers
            // keep their own provider and Loader never receives capability configuration.
            const mcpScope = scope.isolate('mcpClientHost');
            let mcpHostPromise, detectionPromise;
            const loadMcp = () => mcpHostPromise ??= scope.loader.import('@deepseek-ai/dsh-mcp-client').then(module => {
                scope.fiber.assertActive();
                return new module.McpClientHost(mcpScope);
            }).catch(() => { mcpHostPromise = undefined; scope.logger.warn('Somnus runtime module=mcp code=MCP_MODULE_UNAVAILABLE'); throw new Error('MCP module unavailable'); });
            const loadDetection = () => detectionPromise ??= scope.loader.import('@local/somnus-detection').catch(() => {
                detectionPromise = undefined;
                scope.logger.warn('Somnus runtime module=detection code=DETECTION_MODULE_UNAVAILABLE');
                throw new Error('Detection module unavailable');
            });
            const deferred = start => {
                let disposed = false, child, closing;
                return { ready: Promise.resolve().then(async () => { const create = await start(); if (disposed)
                        throw new Error('Runtime mount cancelled'); scope.fiber.assertActive(); child = create(); return child.ready; }), dispose: () => {
                        disposed = true;
                        return closing ??= Promise.resolve().then(() => child?.dispose());
                    } };
            };
            const started = Date.now();
            const instance = createLiveRuntime({
                onPhase({ phase, revision }) { scope.logger.info(`Somnus runtime phase=${phase} revision=${revision} elapsedMs=${Date.now() - started}`); },
                readGate,
                readContract() { try {
                    const path = join(home, 'somnus-runtime-tools.json'), info = lstatSync(path);
                    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
                        throw new Error('Invalid runtime contract file');
                    return JSON.parse(readFileSync(path, 'utf8'));
                }
                catch (error) {
                    if (error.code === 'ENOENT')
                        return undefined;
                    throw error;
                } },
                mountMcp(row, contract) { return deferred(async () => { const host = await loadMcp(); const config = host.validate({ transport: 'streamable-http', serverName: row.id, url: `${contract.origin}/api/assistant/dsh-next-runtime/${contract.lease.id}/mcp/${row.id}`, headers: { Authorization: `Bearer ${row.token}` }, startupTimeoutMs: 20000, closeTimeoutMs: 5000, failOnStartupError: true, reconnect: { enabled: false } }, ['somnus-runtime', row.id]); return () => host.mount(config); }); },
                mountDetection(contract) { return deferred(async () => { const plugin = await loadDetection(); return () => { const fiber = scope.plugin(plugin, { endpoint: `${contract.origin}/api/assistant/dsh-next-runtime/${contract.lease.id}/detection`, token: contract.lease.detection.token }); return { ready: fiber.await(), dispose: () => fiber.dispose() }; }; }); },
            });
            runtime = instance;
            const tick = () => void instance.tick().catch(() => { scope.logger.warn('Somnus live tool connection could not complete'); });
            tick();
            const timer = setInterval(tick, 750);
            timer.unref();
            return async () => { clearInterval(timer); if (runtime === instance)
                runtime = undefined; await instance.dispose(); };
        }, 'Somnus live account tool children');
    });
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/somnus/runtime/status', auth: 'required', handler(request, response) { response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(snapshot())); } }), 'Somnus runtime readiness');
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/somnus/runtime/retry', auth: 'required', handler(request, response) {
            if (request.method !== 'POST' || !canWrite(request)) {
                response.writeHead(403);
                response.end();
                return;
            }
            void runtime?.retry().catch(() => { });
            response.writeHead(202, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            response.end(JSON.stringify({ accepted: true }));
        } }), 'Somnus explicit runtime retry');
    return { snapshot };
}
