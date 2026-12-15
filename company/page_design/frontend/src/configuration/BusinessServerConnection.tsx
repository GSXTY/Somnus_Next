import '../shared/somnus-ui.css';
import {isValidPasswordLength} from '../shared/passwordPolicy';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Descriptions, Input, Modal, Select, Space, Tag } from 'antd';
import { nativeFetch } from '../shared/nativeFetch.mjs';
import {AccountRequestError,accountIdentityKey,accountIdentityFailure,accountUncertainWrite,accountPasswordErrors,accountCreateErrors,filterAccountMembers,validAccountMembers,accountTime} from './accountCenterState';
import './account-center.css';

type User = { id: string; username: string; display_name: string; role: 'admin'|'member'; active: boolean };
type Connection = { url: string; token_saved: boolean; certificate_name: string; certificate_sha256: string; auth_mode?: 'account'|'legacy';
  data_routing_enabled?: boolean;
  data_routing?: { sql_enabled: boolean|null; sql_proposal_enabled: boolean|null; dashboard_enabled?: boolean|null; code: string; checked_at: number|null };
  account?: { authenticated: boolean; needs_login: boolean; user?: User; expires_at?: number }; logout_remote_confirmed?: boolean;
  last_test: null | { online: boolean; code: string; version?: string; sql_enabled?: boolean; deep_analysis_enabled?: boolean } };
const root = '/api/assistant/business-server';
const failures: Record<string,string> = { unauthorized:'凭据已失效，请重新登录或检查令牌', session_expired:'登录已过期，请重新登录', tls_error:'证书验证失败', timeout:'连接超时', connection_failed:'无法连接服务器', redirect_refused:'服务器重定向已拒绝', invalid_health:'响应不是业务服务器', secure_storage_unavailable:'Windows安全存储不可用' };
export function businessRoutingLabel(connection?: Connection) {
  if(connection?.data_routing_enabled!==true)return '业务数据接入未启用';
  if(connection.data_routing?.sql_enabled===true)return '服务器只读查询已启用';
  if(connection.data_routing?.sql_enabled===false)return '已选择服务器查询，服务器SQL能力未开放';
  return '已选择服务器查询，能力待确认';
}

export function BusinessServerConnection({ windowsDesktop,refreshIdentity,identityChanging=false,identityAvailable=true }: { windowsDesktop?: boolean;refreshIdentity?:string;identityChanging?:boolean;identityAvailable?:boolean }) {
  const [connection,setConnection]=useState<Connection>(); const [url,setUrl]=useState(''); const [token,setToken]=useState('');
  const [mode,setMode]=useState<'account'|'legacy'>('account'); const [busy,setBusy]=useState(false); const [loading,setLoading]=useState(true);
  const [error,setError]=useState(''); const [notice,setNotice]=useState(''); const [,setPassword]=useState('');
  const [members,setMembers]=useState<User[]>([]); const [newName,setNewName]=useState(''); const [displayName,setDisplayName]=useState('');
  const [newPassword,setNewPassword]=useState(''); const [newRole,setNewRole]=useState<'member'|'admin'>('member');
  const [reset,setReset]=useState<User>(); const [resetPassword,setResetPassword]=useState('');
  const [currentPassword,setCurrentPassword]=useState(''); const [ownPassword,setOwnPassword]=useState('');
  const [section,setSection]=useState<'security'|'members'|'connection'>('security');
  const [passwordOpen,setPasswordOpen]=useState(false),[ownConfirmation,setOwnConfirmation]=useState(''),[passwordSubmitted,setPasswordSubmitted]=useState(false);
  const [membersState,setMembersState]=useState<'idle'|'loading'|'ready'|'error'>('idle'),[membersError,setMembersError]=useState(''),[memberQuery,setMemberQuery]=useState('');
  const [createOpen,setCreateOpen]=useState(false),[createSubmitted,setCreateSubmitted]=useState(false);
  const [confirm,setConfirm]=useState<{kind:'logout'}|{kind:'clear'}|{kind:'status';member:User}>();
  const [verified,setVerified]=useState(false),[uncertain,setUncertain]=useState(false),[identityIssue,setIdentityIssue]=useState('');
  const file=useRef<HTMLInputElement>(null),active=useRef(true),revision=useRef(0),operation=useRef(false),memberRead=useRef<AbortController>();
  const current=useRef(connection),online=useRef(false),tabs=useRef<HTMLDivElement>(null);
  const editedRef=useRef(false),verifiedRead=useRef<string>();
  const readStamp=JSON.stringify([refreshIdentity||'standalone',identityAvailable,identityChanging]);
  const currentStamp=useRef(readStamp);currentStamp.current=readStamp;
  useEffect(()=>{if(identityChanging||!identityAvailable){online.current=false;setVerified(false);discardMembers();closeSensitive();}},[identityChanging,identityAvailable]);
  const ownErrors=accountPasswordErrors(currentPassword,ownPassword,ownConfirmation),createErrors=accountCreateErrors(newName,newPassword);
  function clearSecrets(){setPassword('');setToken('');setCurrentPassword('');setOwnPassword('');setOwnConfirmation('');setNewPassword('');setResetPassword('');}
  function closeSensitive(){clearSecrets();setPasswordOpen(false);setPasswordSubmitted(false);setCreateOpen(false);setCreateSubmitted(false);setReset(undefined);setConfirm(undefined);}
  function discardMembers(){memberRead.current?.abort();setMembers([]);setMembersState('idle');setMembersError('');setMemberQuery('');}
  function adopt(value:Connection,sync=false){
    if(accountIdentityKey(current.current)!==accountIdentityKey(value)){revision.current++;discardMembers();closeSensitive();setNewName('');setDisplayName('');setNewRole('member');if(sync||!editedRef.current){setUrl(value.url);setMode(value.auth_mode||'account');}verifiedRead.current=undefined;online.current=false;setVerified(false);}
    current.current=value;setConnection(value);if(sync){setUrl(value.url);setMode(value.auth_mode||'account');setToken('');}
  }
  function identityLost(error:unknown){setNotice('');setIdentityIssue(error instanceof AccountRequestError&&(error.status===401||['session_expired','unauthorized','not_authenticated'].includes(error.code))?'expired':'changed');revision.current++;discardMembers();closeSensitive();setNewName('');setDisplayName('');setNewRole('member');online.current=false;setVerified(false);const old=current.current;if(old){const value={...old,account:{authenticated:false,needs_login:true}};current.current=value;setConnection(value);}}
  function failure(error:unknown,write=false){if(accountIdentityFailure(error))identityLost(error);else if(write&&accountUncertainWrite(error)){setUncertain(true);setNotice('操作结果尚未确认，请刷新账号或成员列表核对后再操作。');}setError(error instanceof Error?error.message:'请求失败，请稍后重试');}
  async function refreshStatus(epoch:number){try{const value=await request('/status');if(active.current&&epoch===revision.current)adopt(value);}catch(error){if(active.current&&epoch===revision.current&&accountIdentityFailure(error))failure(error);}}
  function chooseSection(value:'security'|'members'|'connection'){if(busy||loading)return;closeSensitive();memberRead.current?.abort();if(membersState==='loading')setMembersState('idle');setSection(value);}
  function moveTab(event:React.KeyboardEvent<HTMLDivElement>){if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||busy||loading)return;const values:('security'|'members'|'connection')[]=connection?.account?.user?.role==='admin'&&connection.account.user.active===true?['security','members','connection']:['security','connection'];const index=values.indexOf(section),next=event.key==='Home'?values[0]:event.key==='End'?values[values.length-1]:values[(index+(event.key==='ArrowRight'?1:-1)+values.length)%values.length];event.preventDefault();chooseSection(next);tabs.current?.querySelector<HTMLButtonElement>('[data-account-tab="'+next+'"]')?.focus();}

  useEffect(()=>{active.current=true;return()=>{active.current=false;revision.current++;memberRead.current?.abort();};},[]);
  async function request<T=Connection>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
    const control=new AbortController(),abort=()=>control.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)control.abort();
    let timer:ReturnType<typeof setTimeout>|undefined,timedOut=false;
    try{
      const pending=nativeFetch(root+path,body===undefined?{cache:'no-store',signal:control.signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:control.signal});
      const response=await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{timedOut=true;reject(new AccountRequestError('request_timeout','请求超时，请读取最新状态确认结果。'));control.abort();},45000);})]);
      let value:any;try{value=await response.json();}catch{throw new AccountRequestError('invalid_response','服务器响应暂不可读，请读取最新状态。',response.status);}
      if(!response.ok){const code=typeof value?.error==='object'?value.error?.code:undefined,message=typeof value?.error==='string'?value.error:value?.error?.message;throw new AccountRequestError(typeof code==='string'?code:'request_failed',typeof message==='string'&&message.length<=240?message:'请求失败，请稍后重试',response.status);}
      return value as T;
    }catch(error){if(timedOut)throw new AccountRequestError('request_timeout','请求超时，请读取最新状态确认结果。');if(error instanceof AccountRequestError||control.signal.aborted)throw error;throw new AccountRequestError('connection_failed','无法连接服务器，请检查网络后读取最新状态。');}
    finally{if(timer)clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  }
  useEffect(()=>{
    if(!windowsDesktop){setLoading(false);return;}
    if(identityChanging)return;
    const control=new AbortController(),epoch=revision.current,stamp=readStamp;
    online.current=false;setVerified(false);setLoading(true);discardMembers();closeSensitive();
    const isCurrent=()=>active.current&&!control.signal.aborted&&stamp===currentStamp.current&&epoch===revision.current;
    void(async()=>{try{
      let value=await request('/status',undefined,control.signal),checked=false;
      if(value.account?.authenticated&&identityAvailable){try{value=await request('/account/me',undefined,control.signal);checked=true;}
        catch(error){if(!isCurrent())return;if(accountIdentityFailure(error)){adopt(value,!editedRef.current);failure(error);return;}setError(error instanceof Error?error.message:'账号暂未完成在线验证');}}
      if(isCurrent()){adopt(value,!editedRef.current);verifiedRead.current=stamp;online.current=checked&&identityAvailable;setVerified(online.current);}
    }catch(error){if(isCurrent())failure(error);}
    finally{if(active.current&&!control.signal.aborted&&stamp===currentStamp.current)setLoading(false);}})();
    return()=>control.abort();
  },[windowsDesktop,refreshIdentity,identityChanging,identityAvailable]);
  async function run(path:string,body:unknown,success:string){
    if(path==='/account/password'&&(!identityAvailable||identityChanging||!online.current||current.current?.account?.user?.active!==true))return;
    if(operation.current||loading||(uncertain&&body!==undefined&&!['/account/logout','/clear'].includes(path)))return;
    operation.current=true;setBusy(true);setError('');setNotice('');const epoch=revision.current;
    try{const value=await request(path,body);if(active.current&&epoch===revision.current){adopt(value,['/save','/clear','/certificate'].includes(path));
      if(path==='/account/me'){setIdentityIssue('');verifiedRead.current=readStamp;online.current=identityAvailable&&!identityChanging&&value.account?.authenticated===true;setVerified(online.current);setUncertain(false);}
      setNotice(path==='/account/logout'&&!value.logout_remote_confirmed?'已清除本机登录；网络异常，尚未确认远端会话吊销。':success);
      if(['/account/logout','/account/password'].includes(path))closeSensitive();setConfirm(undefined);}}
    catch(error){if(active.current&&epoch===revision.current){failure(error,body!==undefined);if(!accountIdentityFailure(error))await refreshStatus(epoch);}}
    finally{operation.current=false;if(active.current){clearSecrets();setBusy(false);}}
  }
  async function loadMembers(){
    if(operation.current||loading||edited||!identityAvailable||identityChanging||!online.current||current.current?.account?.user?.role!=='admin'||current.current.account.authenticated!==true||current.current.account.user.active!==true)return;
    memberRead.current?.abort();const control=new AbortController();memberRead.current=control;const epoch=revision.current,scope=accountIdentityKey(current.current);setMembersState('loading');setMembersError('');
    try{const value=await request<{members:User[]}>('/account/members',undefined,control.signal);if(active.current&&!control.signal.aborted&&epoch===revision.current&&scope===accountIdentityKey(current.current)){if(!validAccountMembers(value.members))throw new AccountRequestError('invalid_response','成员列表响应异常，请重新读取。');setMembers(value.members);setMembersState('ready');setUncertain(false);}}
    catch(error){if(active.current&&!control.signal.aborted&&epoch===revision.current){if(accountIdentityFailure(error))failure(error);else{setMembersState('error');setMembersError(error instanceof Error?error.message:'成员列表读取失败');}}}
  }
  async function memberAction(body:unknown){
    if(operation.current||loading||edited||uncertain||!identityAvailable||identityChanging||!online.current||current.current?.account?.user?.role!=='admin'||current.current.account.user.active!==true)return;
    operation.current=true;memberRead.current?.abort();setBusy(true);setError('');setNotice('');const epoch=revision.current;
    try{await request('/account/members',body);const value=await request('/status');if(active.current&&epoch===revision.current){adopt(value);setNotice(value.account?.authenticated?'成员已更新，可刷新列表查看最新状态':'密码已更新，请重新登录');setReset(undefined);setConfirm(undefined);setCreateOpen(false);setNewName('');setDisplayName('');setMembers([]);setMembersState('idle');}}
    catch(error){if(active.current&&epoch===revision.current){failure(error,true);if(!accountIdentityFailure(error))await refreshStatus(epoch);}}
    finally{operation.current=false;if(active.current){setNewPassword('');setResetPassword('');setBusy(false);}}
  }
  async function changeDataRouting(enabled:boolean){
    if(operation.current||loading||edited||uncertain||!canChangeRouting)return;
    operation.current=true;setBusy(true);setError('');setNotice('');const epoch=revision.current;
    try{const value=await request('/data-routing',{enabled});if(active.current&&epoch===revision.current){adopt(value);setNotice(businessRoutingLabel(value));}}
    catch(error){if(active.current&&epoch===revision.current){failure(error,true);if(!accountIdentityFailure(error))await refreshStatus(epoch);}}
    finally{operation.current=false;if(active.current)setBusy(false);}
  }
  async function importCertificate(event:React.ChangeEvent<HTMLInputElement>){
    const selected=event.target.files?.[0];event.target.value='';if(!selected||operation.current||busy||loading)return;if(selected.size>65536){setError('证书不得超过 64 KB');return;}
    const epoch=revision.current,scope=accountIdentityKey(current.current);operation.current=true;setBusy(true);
    try{const pem=await selected.text();if(active.current&&epoch===revision.current&&scope===accountIdentityKey(current.current)){operation.current=false;setBusy(false);await run('/certificate',{name:selected.name,pem},'可信证书已保存，请重新验证账号或测试连接');}}
    catch{if(active.current&&epoch===revision.current)setError('无法读取证书文件，请重新选择。');}
    finally{operation.current=false;if(active.current)setBusy(false);}
  }
  const edited=url!==(connection?.url||'')||token.length>0||mode!==(connection?.auth_mode||'account'); const working=busy||loading;
  editedRef.current=edited;
  const identityVisible=identityAvailable&&!identityChanging&&verifiedRead.current===readStamp;
  const signed=identityVisible&&connection?.account?.authenticated; const user=identityVisible?connection?.account?.user:undefined; const admin=signed&&user?.active===true&&user.role==='admin'; const result=connection?.last_test;
  const routing=connection?.data_routing,routingEnabled=connection?.data_routing_enabled===true,canChangeRouting=signed&&user?.active===true&&verified;
  useEffect(()=>{if(!admin){setReset(undefined);setResetPassword('');if(section==='members')setSection('security');}},[admin,section]);
  useEffect(()=>{if(section==='members'&&admin&&verified&&!edited&&membersState==='idle')void loadMembers();},[section,admin,verified,accountIdentityKey(connection)]);
  const shownMembers=filterAccountMembers(members,memberQuery);
  return <section className="somnus-account-center somnus-ui" aria-label="账号中心">
    <header className="ac-identity">
      <div className="ac-avatar" aria-hidden="true">{(user?.display_name||user?.username||'S').slice(0,2).toUpperCase()}</div>
      <div className="ac-identity-copy"><h2>{user?.display_name||user?.username||'账号中心'}</h2>
        <p>{user?`@${user.username} · ${user.role==='admin'?'管理员':'成员'}`:'管理登录与业务连接'}</p></div>
      {windowsDesktop&&<Tag color={signed&&verified?'success':'default'}>{loading?'正在验证':signed?verified?'账号已验证':'账号待在线验证':identityIssue==='expired'?'需要登录':identityIssue==='changed'?'待重新确认':'验证未完成'}</Tag>}
    </header>
    {!windowsDesktop?<Alert type="info" message="仅支持 Windows 桌面账号中心"/>:<Space direction="vertical" style={{width:'100%'}} size="middle">
      <div className="ac-feedback" aria-live="polite">{error&&<Alert type="error" showIcon message={error}/>} {notice&&<Alert type="info" showIcon message={notice}/>}</div>
      {edited&&!loading&&<div className="ac-draft-notice" role="status"><p>连接设置尚未保存，账号密码、成员和数据接入操作暂不可用。</p><Button disabled={working} onClick={()=>{setUrl(current.current?.url||'');setMode(current.current?.auth_mode||'account');setToken('');setNotice('已放弃未保存的连接修改');}}>放弃未保存修改</Button></div>}
      <div ref={tabs} className="ac-tabs" role="tablist" aria-label="账号设置分组" onKeyDown={moveTab}>
        {([['security','账号与安全'],...(admin?[['members','团队成员']]:[]),['connection','业务连接']] as ['security'|'members'|'connection',string][]).map(([value,label])=><button type="button" role="tab" id={'ac-tab-'+value} aria-controls={'ac-panel-'+value} data-account-tab={value} key={value} aria-selected={section===value} tabIndex={section===value?0:-1} disabled={working} onClick={()=>chooseSection(value)}>{label}</button>)}
      </div>
      <section id="ac-panel-security" role="tabpanel" aria-labelledby="ac-tab-security" className="ac-group" hidden={section!=='security'} aria-label="账号与安全">
        <div className="ac-group-heading"><h3>账号概览</h3><p>查看当前身份，管理登录与安全。</p></div>
        {signed&&user?<><dl className="ac-account-facts"><div><dt>用户名</dt><dd>{user.username}</dd></div><div><dt>账号角色</dt><dd>{user.role==='admin'?'管理员':'成员'}</dd></div><div><dt>验证状态</dt><dd>{verified?'已完成本次在线验证':'保留登录，等待在线验证'}</dd></div>{connection.account?.expires_at&&<div><dt>会话有效期至</dt><dd>{accountTime(connection.account.expires_at)}</dd></div>}</dl>
          <div className="ac-action-row"><div><h4>登录密码</h4><p>使用当前密码验证身份，修改后需要重新登录。</p></div><Button disabled={working||edited||!verified||user?.active!==true||uncertain} onClick={()=>{if(passwordOpen)closeSensitive();else{clearSecrets();setPasswordOpen(true);setPasswordSubmitted(false);}}}>{passwordOpen?'收起修改':'修改密码'}</Button></div>
          {passwordOpen&&<form className="ac-password" aria-label="修改密码表单" noValidate onSubmit={event=>{event.preventDefault();setPasswordSubmitted(true);if(Object.values(ownErrors).some(Boolean)){const form=event.currentTarget;requestAnimationFrame(()=>form.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus());return;}if(verified&&!edited&&user?.active===true)void run('/account/password',{current_password:currentPassword,new_password:ownPassword},'密码已修改，所有旧登录已撤销，请重新登录');}}>
            <p className="small-note">新密码为 6–128 个字符；提交成功后会撤销该账号的全部旧登录。</p>
            <label htmlFor="ac-current-password">当前密码<Input.Password id="ac-current-password" name="current-password" aria-label="当前密码" autoComplete="current-password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} disabled={working} aria-invalid={passwordSubmitted&&Boolean(ownErrors.current)} aria-describedby={passwordSubmitted&&ownErrors.current?'ac-current-error':undefined}/></label>{passwordSubmitted&&ownErrors.current&&<p id="ac-current-error" className="ac-field-error">{ownErrors.current}</p>}
            <label htmlFor="ac-new-password">新密码<Input.Password id="ac-new-password" name="new-password" aria-label="新密码" autoComplete="new-password" value={ownPassword} onChange={e=>setOwnPassword(e.target.value)} disabled={working} aria-invalid={passwordSubmitted&&Boolean(ownErrors.next)} aria-describedby={passwordSubmitted&&ownErrors.next?'ac-new-error':undefined}/></label>{passwordSubmitted&&ownErrors.next&&<p id="ac-new-error" className="ac-field-error">{ownErrors.next}</p>}
            <label htmlFor="ac-confirm-password">确认新密码<Input.Password id="ac-confirm-password" name="confirm-password" aria-label="确认新密码" autoComplete="new-password" value={ownConfirmation} onChange={e=>setOwnConfirmation(e.target.value)} disabled={working} aria-invalid={passwordSubmitted&&Boolean(ownErrors.confirmation)} aria-describedby={passwordSubmitted&&ownErrors.confirmation?'ac-confirm-error':undefined}/></label>{passwordSubmitted&&ownErrors.confirmation&&<p id="ac-confirm-error" className="ac-field-error">{ownErrors.confirmation}</p>}
            <Space wrap><Button type="primary" htmlType="submit" loading={busy} disabled={working||edited||!verified||user?.active!==true||uncertain}>修改密码并退出</Button><Button disabled={working} onClick={()=>closeSensitive()}>取消修改</Button></Space>
          </form>}
          <div className="ac-action-row"><div><h4>当前登录</h4><p>退出后返回登录界面。</p></div><Space wrap><Button disabled={working||edited} onClick={()=>void run('/account/me',undefined,'账号状态已刷新')}>刷新账号</Button><Button danger disabled={working} onClick={()=>setConfirm({kind:'logout'})}>退出登录</Button></Space></div>
        </>:<div className="ac-empty"><h4>{loading?'正在读取账号状态':identityIssue==='expired'?'需要重新登录':identityIssue==='changed'?'需要重新确认账号':connection?.account?.needs_login?'需要登录':'暂未取得已验证的账号状态'}</h4><p>{loading?'正在验证当前账号，请稍候。':identityIssue==='expired'?'登录已失效，请回到登录窗口重新验证账号。':identityIssue==='changed'?'权限或连接状态已变化，已隐藏敏感信息。请刷新账号确认当前身份。':'账号状态尚未确认，已保存的账号和当前普通输入会保留，可重新读取。'}</p><Button disabled={working} onClick={()=>void run('/account/me',undefined,'账号状态已刷新')}>重新读取账号</Button></div>}
      </section>
      {admin&&<section id="ac-panel-members" role="tabpanel" aria-labelledby="ac-tab-members" className="ac-group" hidden={section!=='members'} aria-label="成员管理">
        <div className="ac-group-heading ac-member-heading"><div><h3>团队成员</h3><p>管理成员的登录权限。</p></div><Button type="primary" disabled={working||edited||!verified||uncertain} onClick={()=>{clearSecrets();setCreateOpen(true);setCreateSubmitted(false);}}>创建成员</Button></div>
        {!verified&&<Alert type="warning" message="请先刷新账号，完成在线验证后读取成员。"/>}
        <div className="ac-member-toolbar"><label htmlFor="ac-member-search">搜索成员<Input id="ac-member-search" name="member-search" autoComplete="off" aria-label="搜索成员" placeholder="搜索用户名或显示名称…" value={memberQuery} onChange={e=>setMemberQuery(e.target.value)} disabled={!members.length}/></label><Button loading={membersState==='loading'} disabled={working||edited||!verified||membersState==='loading'} onClick={()=>void loadMembers()}>刷新成员列表</Button></div>
        <div className="ac-member-state" aria-live="polite">{membersState==='loading'&&<p role="status">正在读取成员列表…</p>}{membersState==='error'&&<Alert type="error" showIcon message={membersError} description="未确认新的成员状态，请重新读取；不会自动重复成员操作。"/>}</div>
        {members.length>0?<><p className="small-note">已读取 {members.length} 位成员{memberQuery?'，匹配 '+shownMembers.length+' 位':''}。</p><ul className="ac-member-list">{shownMembers.map(member=><li key={member.id} className="ac-member-row"><div className="ac-member-copy"><strong>{member.display_name||member.username}{member.id===user?.id&&<span className="ac-self">本人</span>}</strong><span>@{member.username} · {member.role==='admin'?'管理员':'成员'}</span></div><Tag color={member.active?'success':'default'}>{member.active?'已启用':'已停用'}</Tag><Space wrap><Button danger={member.active} size="small" disabled={working||edited||uncertain||!verified||membersState!=='ready'||member.id===user?.id} onClick={()=>setConfirm({kind:'status',member})}>{member.active?'停用':'启用'}</Button><Button size="small" disabled={working||edited||uncertain||!verified||membersState!=='ready'} onClick={()=>{setReset(member);setResetPassword('');}}>重置密码</Button></Space></li>)}</ul>{!shownMembers.length&&<div className="ac-empty"><h4>没有匹配的成员</h4><p>试试其他用户名或显示名称。</p><Button onClick={()=>setMemberQuery('')}>清除搜索</Button></div>}</>:membersState==='ready'?<div className="ac-empty"><h4>暂无团队成员</h4><p>可以创建成员，或刷新列表确认最新状态。</p></div>:membersState==='idle'&&<p className="small-note">进入此页并验证账号后读取成员列表。</p>}
        {createOpen&&<form className="ac-create-form" aria-label="创建成员表单" noValidate onSubmit={event=>{event.preventDefault();setCreateSubmitted(true);if(Object.values(createErrors).some(Boolean)){const form=event.currentTarget;requestAnimationFrame(()=>form.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus());return;}void memberAction({action:'create',username:newName,display_name:displayName,password:newPassword,role:newRole});}}>
          <div className="ac-group-heading"><h4>创建成员</h4><p>新成员将使用以下用户名和初始密码登录。</p></div>
          <label htmlFor="ac-create-username">用户名<Input id="ac-create-username" name="member-username" autoComplete="off" aria-label="新成员用户名" maxLength={64} placeholder="3–64 位字母、数字或 _.-" value={newName} disabled={working} onChange={e=>setNewName(e.target.value)} aria-invalid={createSubmitted&&Boolean(createErrors.username)}/></label>{createSubmitted&&createErrors.username&&<p className="ac-field-error">{createErrors.username}</p>}
          <label htmlFor="ac-create-display">显示名称<Input id="ac-create-display" name="member-display-name" autoComplete="off" aria-label="新成员显示名称" maxLength={80} value={displayName} disabled={working} onChange={e=>setDisplayName(e.target.value)}/></label>
          <label htmlFor="ac-create-password">初始密码<Input.Password id="ac-create-password" name="member-initial-password" aria-label="新成员初始密码" autoComplete="new-password" value={newPassword} disabled={working} onChange={e=>setNewPassword(e.target.value)} aria-invalid={createSubmitted&&Boolean(createErrors.password)}/></label>{createSubmitted&&createErrors.password&&<p className="ac-field-error">{createErrors.password}</p>}
          <label htmlFor="ac-create-role">成员角色<Select id="ac-create-role" aria-label="新成员角色" value={newRole} disabled={working} onChange={setNewRole} options={[{value:'member',label:'成员'},{value:'admin',label:'管理员'}]}/></label>
          <Space wrap><Button type="primary" htmlType="submit" loading={busy} disabled={working||edited||uncertain||!verified}>创建成员</Button><Button disabled={working} onClick={()=>{clearSecrets();setCreateOpen(false);setCreateSubmitted(false);}}>取消创建</Button></Space>
        </form>}
      </section>}

      <section id="ac-panel-connection" role="tabpanel" aria-labelledby="ac-tab-connection" className="ac-group" aria-label="业务数据接入" hidden={section!=='connection'}>
        <div className="ac-group-heading"><h3>业务连接</h3><p>复用当前账号与可信服务器连接。</p></div>
        <div className="ac-connection-address"><span>服务器地址</span><strong>{connection?.url||'尚未配置'}</strong></div>
        <Tag color={!edited&&result?.online?'success':'default'}>{edited?'有未保存设置':result?.online?'上次连接验证成功':result?'上次验证未通过':'尚未测试连接'}</Tag>

        <Tag color={routingEnabled&&routing?.sql_enabled===true?'success':routingEnabled?'warning':'default'}>{businessRoutingLabel(connection)}</Tag>
        <p className="small-note">使用当前账号访问服务器只读查询与运营总览，无需填写数据库密码。</p>
        <Descriptions column={1} size="small" items={[
          {key:'sql',label:'服务器SQL能力',children:routing?.sql_enabled===true?'已开放':routing?.sql_enabled===false?'未开放':'尚未验证'},
          {key:'proposal',label:'SQL提案能力',children:routing?.sql_proposal_enabled===true?'已开放':routing?.sql_proposal_enabled===false?'未开放':'尚未验证'},
          {key:'checked',label:'最近能力检查',children:typeof routing?.checked_at==='number'?accountTime(routing.checked_at):'尚未检查'},
          {key:'dashboard',label:'运营总览能力',children:routing?.dashboard_enabled===true?'已开放':routing?.dashboard_enabled===false?'未开放':'尚未验证'},
          {key:'deep',label:'接入范围',children:'本开关影响只读查询和运营总览；不会启用深度分析Deep服务'},
        ]}/>
        {routingEnabled&&routing?.code&& !['ok','verified','disabled','verification_required'].includes(routing.code)&&<p className="small-note" role="status">服务器状态：{failures[routing.code]||'服务器能力尚未确认，请重新验证。'}</p>}
        <details className="ac-explanation"><summary>数据如何流转</summary><p className="small-note">选择服务器查询后，查询失败会直接显示服务器错误，不会悄悄回退到本地SQL。服务器连接信息由现有地址、证书和账号提供。</p>
        <p className="small-note">发起的SQL查询、提案与必要参数会发送到服务器；本机日志、会话历史和检测文件不会因为此开关自动上传。</p></details>
        {canChangeRouting?<Space wrap>
          <Button type="primary" loading={busy} disabled={working||edited||uncertain} onClick={()=>void changeDataRouting(true)}>{routingEnabled?'验证服务器能力':'启用服务器只读查询'}</Button>
          {routingEnabled&&<Button disabled={working||edited||uncertain} onClick={()=>void changeDataRouting(false)}>停用服务器查询</Button>}
        </Space>:<p className="small-note">请先完成账号在线验证，再管理本机数据接入偏好。</p>}
      </section>
      <details className="ac-advanced" hidden={section!=='connection'} onToggle={event=>{if(!event.currentTarget.open)setToken('');}}><summary>高级连接设置</summary><Space direction="vertical" style={{width:'100%',marginTop:12}}>
        <p className="small-note">服务器地址或证书变化会要求重新登录。兼容令牌仅用于原有业务连接，不能解锁 Somnus。</p>
      <label>服务器地址<Input aria-label="业务服务器地址" value={url} disabled={working} placeholder="https://服务器地址" autoComplete="off" onChange={e=>{setUrl(e.target.value);setNotice('');}}/></label>
      <Space wrap><Button disabled={working} onClick={()=>file.current?.click()}>导入可信证书</Button><span>{connection?.certificate_name||'未导入证书（使用系统信任）'}</span>
        <input ref={file} type="file" accept=".crt,.pem,.cer" aria-label="导入服务器 PEM 证书" hidden onChange={event=>void importCertificate(event)}/>
      </Space>
      {connection?.certificate_sha256&&<div className="small-note" style={{overflowWrap:'anywhere'}}>证书 SHA-256：{connection.certificate_sha256}</div>}
        <label>业务连接凭据方式 <Select value={mode} disabled={working} onChange={value=>{setMode(value);setToken('');}} options={[{value:'account',label:'本人账号'},{value:'legacy',label:'兼容网关令牌（不能用于应用登录）'}]}/></label>
        {mode==='legacy'&&<label>兼容网关令牌<Input.Password aria-label="业务服务器访问令牌" value={token} disabled={working} autoComplete="new-password" placeholder={connection?.token_saved?'已安全保存；留空保留原值':'管理员提供的业务令牌'} onChange={e=>setToken(e.target.value)}/></label>}
      <Space wrap><Button type="primary" disabled={working} onClick={()=>void run('/save',{url,token,auth_mode:mode},'连接配置已保存')}>保存连接</Button>
        <Button disabled={working||edited||!connection?.url||!(mode==='account'?signed:connection.token_saved)} onClick={()=>void run('/test',{},'')}>测试连接</Button>
        <Button danger disabled={working||!connection} onClick={()=>setConfirm({kind:'clear'})}>清除连接配置</Button></Space>
      {edited&&<span className="small-note">设置尚未保存，登录和远程操作需先保存连接。切换服务器会清除原服务器登录。</span>}
      <Descriptions column={1} size="small" items={[{key:'status',label:'连接状态',children:<Tag color={!edited&&result?.online?'success':'default'}>{edited?'未保存':!result?'未测试':result.online?'连接成功':failures[result.code]||'连接失败'}</Tag>},{key:'routing',label:'数据路由',children:businessRoutingLabel(connection)}]}/>
      </Space></details>
      <p className="small-note">密码只用于当前请求，不保存。退出后返回登录界面。</p>
      <Modal rootClassName="somnus-account-dialog somnus-ui" title={confirm?.kind==='logout'?'退出当前账号':confirm?.kind==='clear'?'清除本机连接配置':confirm?.kind==='status'?(confirm.member.active?'停用成员':'启用成员'):'确认操作'} open={Boolean(confirm)} confirmLoading={busy} okText="确认操作" cancelText="取消" okButtonProps={{danger:confirm?.kind==='status'?confirm.member.active:true,disabled:working}} onCancel={()=>{if(!working)setConfirm(undefined);}} onOk={()=>{if(!confirm||working)return;if(confirm.kind==='logout')void run('/account/logout',{},'已退出账号');else if(confirm.kind==='clear')void run('/clear',{},'已清除本机连接配置');else void memberAction({action:'status',id:confirm.member.id,active:!confirm.member.active});}} destroyOnHidden>
        <p>{confirm?.kind==='logout'?'将清除本机登录并返回登录窗口。':confirm?.kind==='clear'?'将清除本机连接设置并要求重新登录，不会删除服务器上的业务数据。':confirm?.kind==='status'?(confirm.member.active?'停用后，该成员将无法继续登录；已有业务记录保留。':'启用后，该成员可以使用原账号重新登录。'):''}</p>{confirm?.kind==='status'&&<p><strong>{confirm.member.display_name||confirm.member.username}</strong>（@{confirm.member.username}）</p>}
      </Modal>
      <Modal rootClassName="somnus-account-dialog somnus-ui" title={'重置密码：'+(reset?.display_name||reset?.username||'')} open={Boolean(admin&&reset)} confirmLoading={busy} okText="确认重置密码" cancelText="取消" okButtonProps={{disabled:working||!admin||!verified||uncertain||!isValidPasswordLength(resetPassword)||edited}} onCancel={()=>{if(!busy){setReset(undefined);setResetPassword('');}}} onOk={()=>admin&&verified&&reset&&void memberAction({action:'password',id:reset.id,password:resetPassword})} destroyOnHidden>
        <Input.Password aria-label="重置成员密码" autoComplete="new-password" placeholder="新密码（6–128字符）" value={resetPassword} disabled={busy} onChange={e=>setResetPassword(e.target.value)}/><p>会立即撤销该账号所有登录，请通过安全方式告知成员新密码。</p>{reset?.id===user?.id&&<p>正在重置你自己的密码，完成后需要重新登录。</p>}
      </Modal>
    </Space>}
  </section>;
}
