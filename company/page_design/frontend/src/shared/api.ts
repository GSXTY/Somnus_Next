import type { Dashboard, Source, UserDetail } from './types';
import { validateDashboard } from './logic.mjs';
import { nativeFetch } from './nativeFetch.mjs';

const dashboardErrors: Record<string, string> = {
  session_expired: '账号已过期，请重新登录后重试',
  unauthorized: '账号验证失败，请重新登录后重试',
  forbidden: '当前账号无法访问服务器运营总览',
  feature_upgrade_required: '服务器尚未启用运营总览，请联系管理员升级',
  dashboard_unavailable: '服务器运营总览暂时不可用，请稍后重试',
  dashboard_disabled: '服务器尚未开放运营总览',
  data_routing_disabled: '服务器业务数据接入已停用，请在账号中心启用',
  timeout: '服务器运营总览请求超时，请点击刷新重试',
  connection_failed: '无法连接运营总览服务器，请检查网络后重试',
  tls_error: '服务器证书验证失败，请检查账号中心的可信证书',
};

async function readJSON(url: string, signal: AbortSignal) {
  const response = await nativeFetch(url, { signal, cache: 'no-store' });
  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json();
      detail = typeof body.error === 'string' ? `：${body.error}`
        : body.error && typeof body.error.code === 'string' ? `：${dashboardErrors[body.error.code] || '服务器数据暂不可用，请稍后重试'}` : '';
    } catch { /* preserve HTTP status */ }
    throw new Error(`服务返回 ${response.status}${detail}`);
  }
  return response.json();
}
export async function fetchDashboard(source: Source, model: string, signal: AbortSignal, days: 7 | 14 | 30 = 7): Promise<Dashboard> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: () => void = () => {};
  try {
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(dashboardErrors.timeout)), 30_000);
      onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const data = await Promise.race([
      readJSON('/api/workbench?' + new URLSearchParams({ source, model, ...(days === 7 ? {} : { days: String(days) }) }), signal), interrupted,
    ]);
    signal.throwIfAborted();
    const checked = validateDashboard(data, source) as Dashboard;
    if (source === 'live' && checked.source.connected) {
      const actual = Math.round((Date.parse(checked.period.end_date) - Date.parse(checked.period.start_date)) / 86400000) + 1;
      if (actual !== days) throw new Error('服务器尚未支持所选周期，请先升级服务端；未用其他周期的数据代替。');
    }
    return checked;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
export async function fetchUser(id: string, source: Source, signal: AbortSignal): Promise<UserDetail> {
  const data = await readJSON(`/api/workbench/users/${encodeURIComponent(id)}?` + new URLSearchParams({ source }), signal);
  if (!data || data.source?.mode !== 'demo' || source !== 'demo' || data.user?.id !== id || data.waveform?.origin !== 'synthetic' || !Array.isArray(data.waveform?.channels) || !Array.isArray(data.events) || data.event_count !== data.events.length || data.event_count !== data.user.events_24h) throw new Error('用户详情来源、目标或事件数量不匹配');
  return data as UserDetail;
}
