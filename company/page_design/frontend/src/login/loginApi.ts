import { nativeFetch } from '../shared/nativeFetch.mjs';
export type LoginGate = { authenticated: boolean; reason: string; verified_until?: number; connectivity?: 'online'|'reconnecting'|'locked'; retryable?: boolean; grace_until?: number; last_verified_at?: number; session_expires_at?: number; next_retry_at?: number; valid_for_seconds?: number };
export type LoginConnection = { url: string; certificate_name?: string; certificate_sha256?: string;
  recent_accounts?: {username:string;display_name:string}[];
  account?: { saved?: boolean; authenticated: boolean; user?: { username: string; display_name?:string } } };
export class LoginRequestError extends Error {constructor(public code:string,message:string){super(message)}}
export function canRetryLoginConnection(error:unknown){return !(error instanceof LoginRequestError)||['timeout','connection_failed','account_api_unavailable','account_request_failed'].includes(error.code)}
export async function loginRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await nativeFetch(path, body === undefined ? { cache: 'no-store', signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const value = await response.json();
  signal?.throwIfAborted();
  if (!response.ok) throw new LoginRequestError(value.error?.code||'account_request_failed',typeof value.error === 'string' ? value.error : value.error?.message || '请求失败，请稍后重试。');
  return value as T;
}
export const businessRoot = '/api/assistant/business-server';
export async function verifyDesktopLogin() {
  return loginRequest<LoginGate>('/api/desktop-login/verify', {});
}
export async function submitDesktopLogin(username: string, password: string) {
  await loginRequest(businessRoot + '/account/login', { username, password });
  // A successful credential exchange alone cannot unlock the desktop.
  return verifyDesktopLogin();
}
export function verificationMessage(reason: string) {
  const messages: Record<string, string> = {
    login_required: '请登录账号后使用 Somnus。', session_expired: '登录已过期或被撤销，请重新登录。',
    unauthorized: '登录已失效，请重新输入账号和密码。', tls_error: '服务器证书验证失败，请检查服务器地址和可信证书。',
    connection_failed: '暂时无法连接账号服务器，请检查网络后重试。', timeout: '账号验证超时，请重试。',
    account_api_unavailable: '账号服务尚未启用或暂不可用，请联系管理员。', configuration_incomplete: '请先配置服务器地址。',
    network_verification_unavailable: '暂时无法在线验证，将自动重试；账号仍保留，可点击验证已保存账号。',
    verification_expired: '在线验证已到期，请重新验证账号。', account_disabled: '账号已停用，请联系管理员。',
    configuration_changed: '服务器或登录身份已改变，请重新验证账号。', session_disabled: '账号权限已失效，请联系管理员或重新登录。',
    settings_changed: '服务器设置或账号身份已改变，请重新验证账号。',
    verification_required: '本次启动尚未完成在线验证，请登录或验证已保存账号。',
    invalid_account_response: '账号服务器响应异常，无法确认登录，请重试或联系管理员。',
    forbidden: '当前账号没有使用权限，请联系管理员。',
    secure_storage_unavailable: 'Windows安全存储暂不可用，请重试或重新登录。',
    redirect_refused: '服务器重定向已拒绝，请检查服务器地址。',
    account_request_failed: '账号服务请求失败，请稍后重新验证。',
    authentication_changing: '正在更新账号验证，请稍候。',
  };
  return messages[reason] || '账号尚未通过在线验证，请重试或检查服务器设置。';
}
export function loginGateNotice(gate: LoginGate) {
  if(gate.retryable===true&&!gate.authenticated)return '暂时无法在线验证，将自动重试，账号仍保留；无需因为网络异常重复输入密码。';
  return verificationMessage(gate.reason);
}
export function reconnectionNotice(gate?: LoginGate) {
  return gate?.authenticated===true&&gate.connectivity==='reconnecting'?'正在重新连接账号服务，已保留当前工作':undefined;
}
