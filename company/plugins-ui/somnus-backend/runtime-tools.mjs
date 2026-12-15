/** Live, scoped business-tool composition. Capabilities never become Loader entry configuration. */
import { createHash } from 'node:crypto';
const SERVERS = new Set(['database', 'text-to-sql', 'feedback-records', 'team-feedback']);
export function accountKey(gate) { return gate?.authenticated === true && /^[a-f0-9]{32}$/u.test(gate.instance_id ?? '') && Number.isSafeInteger(gate.generation) && gate.generation >= 0 && /^[a-f0-9]{64}$/u.test(gate.account_scope ?? '') ? `${gate.instance_id}:${gate.generation}:${gate.account_scope}` : ''; }
export function validateRuntimeContract(raw, key) {
    if (!raw || raw.schema !== 1 || raw.accountKey !== key || !key)
        throw new Error('Invalid runtime identity');
    const url = new URL(raw.origin);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || Number(url.port) < 1 || Number(url.port) > 65535 || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.origin !== raw.origin)
        throw new Error('Invalid runtime origin');
    const lease = raw.lease;
    if (!/^[a-f0-9]{32}$/u.test(lease?.id ?? '') || !Array.isArray(lease.data_servers) || !lease.data_servers.length)
        throw new Error('Invalid runtime lease');
    const seen = new Set();
    for (const row of lease.data_servers) {
        if (!SERVERS.has(row?.id) || seen.has(row.id) || !/^[a-f0-9]{64}$/u.test(row.token ?? ''))
            throw new Error('Invalid runtime data capability');
        seen.add(row.id);
    }
    if (lease.detection?.version !== 1 || !/^[a-f0-9]{64}$/u.test(lease.detection.token ?? ''))
        throw new Error('Invalid runtime detection capability');
    return { schema: 1, accountKey: key, origin: url.origin, lease: { id: lease.id, data_servers: lease.data_servers.map(({ id, token }) => ({ id, token })), detection: { version: 1, token: lease.detection.token } } };
}
export function createLiveRuntime({ readGate, readContract, mountMcp, mountDetection, onPhase = () => { }, handshakeTimeoutMs = 25000, closeTimeoutMs = 7000 }) {
    let phase = { phase: 'signed-out', accountKey: '', revision: 0, unavailable: [] }, target, epoch = 0, stopped = false, work = Promise.resolve();
    const active = new Map(), disposals = new WeakMap();
    let names = [], sampling, retrying, forceRetry = false, interrupt = () => { };
    const CANCELLED = Symbol('cancelled');
    const bounded = (promise, ms) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Runtime operation timeout')), ms); })]).finally(() => clearTimeout(timer)); };
    const publish = value => { phase = { ...phase, reason: undefined, retryable: false, ...value, revision: phase.revision + 1 }; onPhase({ phase: phase.phase, revision: phase.revision }); };
    const unavailable = () => names.filter(id => !active.get(id)?.healthy);
    const retire = records => Promise.allSettled([...records].map(record => {
        record.healthy = false;
        record.off?.();
        record.off = undefined;
        let pending = disposals.get(record);
        if (!pending) {
            pending = bounded(Promise.resolve().then(() => record.handle.dispose()), closeTimeoutMs).then(result => {
                if (result && (result.closeConfirmed === false || result.cleanupError))
                    throw new Error('Runtime cleanup incomplete');
                if (active.get(record.id) === record)
                    active.delete(record.id);
            }).catch(() => { record.cleanupFailed = true; throw new Error('Runtime cleanup incomplete'); });
            disposals.set(record, pending);
        }
        return pending;
    }));
    const signature = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const observe = (record, status, contractSignature) => {
        if (!status?.onChange)
            return;
        const changed = next => {
            if (stopped || target !== contractSignature || active.get(record.id) !== record || !record.healthy || next.state === 'connected')
                return;
            record.healthy = false;
            publish({ phase: [...active.values()].some(record => record.cleanupFailed) ? 'error' : 'degraded', unavailable: unavailable() });
            void retire([record]).then(results => {
                if (!stopped && target === contractSignature && results.some(result => result.status === 'rejected')) {
                    publish({ phase: 'error', unavailable: unavailable() });
                }
            });
        };
        record.off = status.onChange(changed);
        changed(status.current());
    };
    const schedule = (desired, force = false) => {
        if (stopped)
            return Promise.resolve();
        if (target === desired.signature && !force)
            return work;
        const partial = target === desired.signature && force && phase.phase === 'degraded';
        target = desired.signature;
        const version = ++epoch;
        interrupt();
        const closing = retire(partial ? [...active.values()].filter(record => !record.healthy) : active.values());
        if (!partial)
            names = desired.contract ? [...desired.contract.lease.data_servers.map(row => row.id), 'respiratory-detection'] : [];
        publish({ phase: partial ? 'degraded' : desired.phase, accountKey: desired.key, reason: desired.reason, retryable: desired.retryable === true, unavailable: partial ? unavailable() : [] });
        work = work.catch(() => { }).then(async () => {
            const closed = await closing;
            if (closed.some(result => result.status === 'rejected')) {
                if (version === epoch)
                    publish({ phase: 'error', unavailable: unavailable() });
                return;
            }
            if (stopped || version !== epoch || !desired.contract)
                return;
            const mounted = [];
            let cancel;
            const cancelled = new Promise(resolve => { cancel = () => resolve(CANCELLED); });
            interrupt = cancel;
            const mount = (id, start) => {
                if (active.get(id)?.healthy)
                    return;
                try {
                    const record = { id, handle: start(), healthy: false, off: undefined };
                    active.set(id, record);
                    mounted.push(record);
                }
                catch { }
            };
            for (const row of desired.contract.lease.data_servers)
                mount(row.id, () => mountMcp(row, desired.contract));
            mount('respiratory-detection', () => mountDetection(desired.contract));
            const results = await Promise.allSettled(mounted.map(record => bounded(Promise.race([Promise.resolve(record.handle.ready), cancelled]), handshakeTimeoutMs)));
            if (stopped || version !== epoch || results.some(result => result.status === 'fulfilled' && result.value === CANCELLED)) {
                await retire(mounted);
                return;
            }
            let key, current, checkedGate;
            try {
                checkedGate = await readGate();
                key = accountKey(checkedGate);
                current = validateRuntimeContract(await readContract(), key);
            }
            catch { }
            if (version !== epoch || key !== desired.key || !current || signature(current) !== desired.signature) {
                await retire(active.values());
                if (version === epoch) {
                    target = undefined;
                    publish({ phase: key ? 'connecting' : checkedGate?.authenticated === false ? 'signed-out' : 'error', accountKey: key ?? '',
                        ...(!checkedGate ? { reason: 'status-unavailable', retryable: true } : {}), unavailable: [] });
                }
                return;
            }
            const failed = [];
            for (let i = 0; i < mounted.length; i++) {
                const record = mounted[i], result = results[i];
                if (result.status === 'fulfilled' && (!result.value?.current || result.value.current().state === 'connected')) {
                    record.healthy = true;
                    observe(record, result.value, desired.signature);
                }
                else
                    failed.push(record);
            }
            const retired = await retire(failed);
            if (stopped || version !== epoch)
                return;
            const missing = unavailable();
            publish({ phase: retired.some(result => result.status === 'rejected') || [...active.values()].some(record => record.cleanupFailed) ? 'error' : missing.length ? 'degraded' : 'ready', accountKey: desired.key, unavailable: missing });
        });
        return work;
    };
    const sample = async () => {
        let gate;
        try {
            gate = await readGate();
        }
        catch { }
        const key = accountKey(gate);
        if (stopped)
            return;
        if (!gate)
            return { signature: 'status-unavailable', phase: 'error', reason: 'status-unavailable', retryable: true, key: '' };
        if (!key && gate.authenticated !== false)
            return { signature: 'invalid-gate', phase: 'error', key: '' };
        if (!key)
            return { signature: 'signed-out', phase: 'signed-out', key: '' };
        let raw;
        try {
            raw = await readContract();
        }
        catch {
            return { signature: 'invalid:' + key, phase: 'error', key };
        }
        if (stopped)
            return;
        if (!raw || raw.accountKey !== key)
            return { signature: 'waiting:' + key, phase: 'connecting', key };
        let contract;
        try {
            contract = validateRuntimeContract(raw, key);
        }
        catch {
            return { signature: 'invalid:' + key, phase: 'error', key };
        }
        return { signature: signature(contract), phase: 'connecting', key, contract };
    };
    const tick = (force = false) => {
        if (stopped)
            return Promise.resolve();
        forceRetry ||= force;
        if (sampling)
            return sampling.then(result => result.work);
        const pending = sample().then(desired => { const forced = forceRetry; forceRetry = false; return { work: desired ? schedule(desired, forced) : Promise.resolve() }; });
        sampling = pending;
        void pending.finally(() => { if (sampling === pending)
            sampling = undefined; }).catch(() => { });
        return pending.then(result => result.work);
    };
    return {
        tick: () => tick(false),
        retry: () => { if (retrying)
            return retrying; if (!['error', 'degraded'].includes(phase.phase))
            return Promise.resolve(); const pending = tick(true).finally(() => { if (retrying === pending)
            retrying = undefined; }); retrying = pending; return pending; },
        snapshot: () => ({ ...phase, unavailable: [...phase.unavailable] }),
        async dispose() { stopped = true; epoch++; interrupt(); await retire(active.values()); await work.catch(() => { }); },
    };
}
