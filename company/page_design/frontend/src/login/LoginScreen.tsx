import '../shared/somnus-ui.css';
import {isValidPasswordLength} from '../shared/passwordPolicy';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoginRequestError,canRetryLoginConnection,businessRoot, loginGateNotice, loginRequest, submitDesktopLogin, verifyDesktopLogin, type LoginConnection, type LoginGate } from './loginApi';
import somnusMark from '../../../../electron/brand/somnus.png';
import {RecentAccountPicker} from './RecentAccountPicker';

export function LoginScreen({ onReturn }: { onReturn?: () => void } = {}) {
  const [connection, setConnection] = useState<LoginConnection>();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [entering, setEntering] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [gate,setGate]=useState<LoginGate>();
  const [showPassword,setShowPassword]=useState(false),[retryConnection,setRetryConnection]=useState(false);
  const alive = useRef(true);
  const certificateFile = useRef<HTMLInputElement>(null);
  const passwordInput=useRef<HTMLInputElement>(null),loadEpoch=useRef(0),configurationEpoch=useRef(0),connectionRef=useRef(connection),focusPassword=useRef(false);
  connectionRef.current=connection;
  async function initialize() {
    const token=++loadEpoch.current,configuration=configurationEpoch.current;
    setLoading(true);setError('');setRetryConnection(false);
    const saved=loginRequest<LoginConnection>(businessRoot+'/status').then(value=>{
      if(!alive.current||token!==loadEpoch.current||configuration!==configurationEpoch.current)return;
      setConnection(value);setUrl(value.url);setUsername(current=>current||value.account?.user?.username||value.recent_accounts?.[0]?.username||'');
    }).catch(failure=>{if(alive.current&&token===loadEpoch.current){setError(failure instanceof Error?failure.message:'无法读取账号配置，请重试连接。');setRetryConnection(true);}})
      .finally(()=>{if(alive.current&&token===loadEpoch.current)setLoading(false);});
    const status=loginRequest<LoginGate>('/api/desktop-login/status').then(value=>{if(alive.current&&token===loadEpoch.current&&configuration===configurationEpoch.current)setGate(value);})
      .catch(()=>{if(alive.current&&token===loadEpoch.current)setNotice('暂时无法读取登录状态，可重试连接或使用密码登录。');});
    await Promise.allSettled([saved,status]);
  }
  useEffect(()=>{alive.current=true;void initialize();return()=>{alive.current=false;loadEpoch.current++;};},[]);
  useEffect(()=>{
    const control=new AbortController();let pending=false;
    const check=async()=>{if(pending)return;pending=true;const configuration=configurationEpoch.current;try{const value=await loginRequest<LoginGate>('/api/desktop-login/status',undefined,control.signal);if(!control.signal.aborted&&configuration===configurationEpoch.current)setGate(previous=>previous?.authenticated===value.authenticated&&previous?.reason===value.reason&&previous?.retryable===value.retryable&&previous?.connectivity===value.connectivity?previous:value);}catch{ /* The native host owns authorization and retries; do not infer success. */ }finally{pending=false;}};
    const timer=window.setInterval(()=>void check(),3000);return()=>{clearInterval(timer);control.abort();};
  },[]);
  useEffect(()=>{
    if(!gate)return;
    setEntering(gate.authenticated===true);
    if(gate.authenticated){setError('');setNotice('');}
    else if(gate.retryable){setError('');setNotice(loginGateNotice(gate));}
    else if(gate.reason==='login_required')setNotice('');
    else if(gate.reason==='authentication_changing')setNotice(loginGateNotice(gate));
    else setError(loginGateNotice(gate));
  },[gate]);
  async function attempt(operation: () => Promise<LoginGate>) {
    if (busy || loading) return;
    setBusy(true); setError(''); setNotice('');setRetryConnection(false);
    try {
      const gate = await operation();
      if (!alive.current) return;
      setGate(gate);
      {const original=connectionRef.current?.url;void loginRequest<LoginConnection>(businessRoot+'/status').then(saved=>{if(alive.current&&connectionRef.current?.url===original)setConnection(saved);}).catch(()=>{});}
      if (gate.authenticated !== true) setError(loginGateNotice(gate));
    } catch (failure) { if(alive.current){setError(failure instanceof Error?failure.message:'登录失败，请重试。');setRetryConnection(canRetryLoginConnection(failure));focusPassword.current=failure instanceof LoginRequestError&&failure.code==='invalid_credentials';} }
    finally { if (alive.current) { setBusy(false); setPassword('');setShowPassword(false); } }
  }
  useEffect(()=>{if(!busy&&focusPassword.current){focusPassword.current=false;passwordInput.current?.focus();}},[busy,error]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (url !== connection?.url) { setError('服务器地址尚未保存，请展开服务器设置保存后再登录。'); return; }
    if (!isValidPasswordLength(password)) { setError('密码需要 6–128 个字符。'); return; }
    const secret = password; setPassword('');
    void attempt(() => submitDesktopLogin(username, secret));
  }
  async function configure(path: string, body: unknown, success: string) {
    if (busy || loading) return;
    configurationEpoch.current++;loadEpoch.current++;setBusy(true); setError(''); setNotice(''); setPassword('');setShowPassword(false);
    try {
      const saved = await loginRequest<LoginConnection>(businessRoot + path, body);
      if (alive.current) { setConnection(saved); setUrl(saved.url);setUsername(saved.account?.user?.username||saved.recent_accounts?.[0]?.username||''); setNotice(success); }
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : '服务器设置保存失败。'); }
    finally { if (alive.current) setBusy(false); }
  }
  async function removeRecent(name:string) {
    const original=connectionRef.current?.url,configuration=configurationEpoch.current;
    if(busy||loading)return false;
    setBusy(true);setError('');setNotice('');
    try{const saved=await loginRequest<LoginConnection>(businessRoot+'/account/recent/remove',{username:name});
      if(!alive.current||connectionRef.current?.url!==original||configurationEpoch.current!==configuration)return false;
      setConnection(saved);setNotice('已移除最近账号记录，不影响当前保存的会话。');return true;
    }catch(failure){if(alive.current)setError(failure instanceof Error?failure.message:'无法移除账号记录，请重试。');return false;}
    finally{if(alive.current)setBusy(false);}
  }
  function changeUsername(value:string){setUsername(value);setPassword('');setShowPassword(false);setError('');setNotice('');}
  const recent=connection?.recent_accounts||[];
  const savedMatches=Boolean(connection?.account?.saved&&connection.account.user?.username&&username.trim().toLowerCase()===connection.account.user.username.toLowerCase()&&url===connection.url);
  const disabled = busy || loading || entering;
  return <main className="somnus-login-page somnus-ui">
    <section className="somnus-login-card" aria-labelledby="somnus-login-heading">
      <header><div className="somnus-login-card-topline"><div className="somnus-login-brand"><img className="somnus-login-mark" src={somnusMark} width="40" height="40" alt=""/><span>Somnus</span></div>{onReturn && <button type="button" className="somnus-login-return" onClick={onReturn}>返回工作台</button>}</div><h1 id="somnus-login-heading">{entering ? '正在进入工作台' : '登录 Somnus'}</h1>
        <p>{entering ? '账号已验证，正在准备你的工作区。'
          : recent.length === 0 && !connection?.account?.saved
            ? '这是公司内部工具，请使用团队账号登录。首次使用请联系管理员开通账号。'
            : '使用团队账号，继续你的工作。'}</p>
        <p className="somnus-login-server">
          <span className="somnus-login-server-dot" data-saved={connection?.account?.saved ? 'yes' : 'no'} aria-hidden="true" />
          <span className="somnus-login-server-status">{connection?.url?'已配置':'未配置'}</span><span>{connection?.url||'尚未配置业务服务器'}</span>
        </p></header>
      <div className="somnus-login-feedback" aria-live="polite" aria-atomic="true">
      {error && <p className="somnus-login-error" role="alert">{error}</p>}
      {notice && <p className="somnus-login-notice" role="status">{notice}</p>}
      {loading && <p role="status">正在读取登录状态…</p>}
      {(retryConnection||gate?.retryable)&&!entering&&<button type="button" className="somnus-login-retry" disabled={busy||loading} onClick={()=>void initialize()}>重试连接</button>}
      </div>
      {!entering && <>
        <form onSubmit={submit} aria-label="Somnus 账号登录">
          <RecentAccountPicker accounts={recent} username={username} disabled={disabled} onChange={changeUsername} onSelect={value=>{changeUsername(value);passwordInput.current?.focus();}} onRemove={removeRecent}/>
          <div className="somnus-login-password-group"><label htmlFor="somnus-password">密码</label><div className="somnus-login-password-wrap">
          <input ref={passwordInput} id="somnus-password" name="password" type={showPassword?'text':'password'} autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} disabled={disabled} minLength={6} maxLength={128} aria-describedby="somnus-password-help" aria-invalid={password.length>0&&!isValidPasswordLength(password)} required placeholder="输入密码" />
          <button type="button" className="somnus-login-password-toggle" aria-label={showPassword?'隐藏密码':'显示密码'} aria-pressed={showPassword} disabled={disabled} onMouseDown={event=>event.preventDefault()} onClick={()=>{setShowPassword(value=>!value);passwordInput.current?.focus();}}>{showPassword?'隐藏':'显示'}</button></div></div>
          <p id="somnus-password-help" className="somnus-login-password-help">密码为 6–128 个字符。{password.length>0&&!isValidPasswordLength(password)?'请至少输入 6 个字符后登录。':''}</p>
          <p className="somnus-login-remember">仅记住成功登录的账号名，不保存密码。</p>
          <button type="submit" className="somnus-login-primary" disabled={disabled || !connection?.url || !username || !isValidPasswordLength(password)}>{busy ? '正在验证…' : '登录'}</button>
        </form>
        {savedMatches && <button type="button" className="somnus-login-secondary" disabled={disabled} onClick={() => void attempt(verifyDesktopLogin)}>继续在线验证 @{connection?.account?.user?.username}</button>}
        <details className="somnus-login-help"><summary>忘记密码？</summary><p>请联系团队管理员重置密码。管理员重置后，使用新密码重新登录。</p></details>
        <details className="somnus-login-settings"><summary>服务器设置</summary>
          <p>服务器地址与证书由管理员提供。首次连接或网络异常时可在这里检查。</p>
          <label htmlFor="somnus-server">服务器地址</label>
          <input id="somnus-server" type="url" value={url} autoComplete="off" placeholder="https://服务器地址" disabled={disabled} onChange={event => setUrl(event.target.value)} />
          <button type="button" disabled={disabled || !url} onClick={() => void configure('/save', { url, token: '', auth_mode: 'account' }, '服务器设置已保存，请登录或重新验证账号。')}>保存服务器设置</button>
          <div className="somnus-login-cert"><span>{connection?.certificate_name || '使用系统可信证书'}</span>
            <button type="button" disabled={disabled} onClick={() => certificateFile.current?.click()}>导入可信证书</button></div>
          <input ref={certificateFile} hidden type="file" accept=".crt,.pem,.cer" aria-label="导入服务器可信证书" onChange={async event => {
            const file = event.target.files?.[0]; event.target.value = ''; if (!file || disabled) return;
            if (file.size > 65536) { setError('证书不得超过64KB。'); return; }
            try { await configure('/certificate', { name: file.name, pem: await file.text() }, '可信证书已保存，请重新登录或验证。'); }
            catch { setError('无法读取所选证书。'); }
          }} />
          {connection?.certificate_sha256 && <p className="somnus-login-fingerprint">证书 SHA-256：{connection.certificate_sha256}</p>}
        </details>
      </>}
      <footer>账号权限在线验证；本地会话、检测记录和密钥不会因此上传或删除。</footer>
    </section>
  </main>;
}
