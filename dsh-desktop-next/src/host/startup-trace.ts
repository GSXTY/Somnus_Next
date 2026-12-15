/** Low-volume startup evidence before plugin diagnostics become available. No profile/config values are recorded. */
export function createHostStartupTrace(record: (event: string, fields: Record<string, string | number | boolean>) => void, options: {
  now?: () => number; cpu?: () => { user: number; system: number };
  interval?: (callback: () => void, ms: number) => ReturnType<typeof setInterval>;
  clear?: (timer: ReturnType<typeof setInterval>) => void;
} = {}) {
  const now = options.now ?? (() => performance.now());
  const cpu = options.cpu ?? (() => process.cpuUsage());
  const started = now();
  let phase = 'profile-prepare', since = started, previousTick = started, lastReport = started;
  let baseline = cpu(), maxDelayMs = 0, stopped = false;
  const emit = (event: string, extra: Record<string, string | number | boolean> = {}) => {
    const at = now(), used = cpu();
    try { record(event, { phase, elapsedMs: Math.round(at - started), phaseMs: Math.round(at - since),
      cpuMs: Math.round((used.user - baseline.user + used.system - baseline.system) / 1000), maxDelayMs: Math.round(maxDelayMs), ...extra }); }
    catch { /* Evidence must not change startup or its original error. */ }
  };
  const timer = (options.interval ?? setInterval)(() => {
    if (stopped) return;
    const at = now();
    maxDelayMs = Math.max(maxDelayMs, at - previousTick - 1000, 0);
    previousTick = at;
    if (at - lastReport >= 15000) { emit('startup.wait'); lastReport = at; }
  }, 1000);
  timer.unref?.();
  emit('startup.stage');
  return {
    enter(next: string) {
      if (stopped || next === phase) return;
      maxDelayMs = Math.max(maxDelayMs, now() - previousTick - 1000, 0);
      emit('startup.stage-complete');
      phase = next; since = now(); previousTick = since; baseline = cpu(); maxDelayMs = 0;
      emit('startup.stage');
    },
    finish(ok: boolean) {
      if (stopped) return;
      // Include synchronous work even if it prevented the sampler from running.
      maxDelayMs = Math.max(maxDelayMs, now() - previousTick - 1000, 0);
      emit('startup.complete', { ok }); stopped = true;
      (options.clear ?? clearInterval)(timer);
    },
  };
}
