import {useEffect,useRef,useState} from 'react';
export type RecentAccount={username:string;display_name:string};
export function RecentAccountPicker({accounts,username,disabled,onChange,onSelect,onRemove}:{accounts:RecentAccount[];username:string;disabled:boolean;onChange(value:string):void;onSelect(value:string):void;onRemove(username:string):Promise<boolean>}){
 const [open,setOpen]=useState(false),[index,setIndex]=useState(0),[removing,setRemoving]=useState('');
 const root=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null),buttons=useRef<(HTMLButtonElement|null)[]>([]);
 const selected=accounts.find(account=>account.username.toLowerCase()===username.toLowerCase());
 useEffect(()=>{if(!open)return;const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false)};const target=document;target.addEventListener('pointerdown',outside);return()=>target.removeEventListener('pointerdown',outside)},[open]);
 useEffect(()=>{if(open&&!disabled){if(accounts.length)buttons.current[Math.min(index,accounts.length-1)]?.focus();else input.current?.focus();}},[open,index,accounts,disabled]);
 function choose(account:RecentAccount){setOpen(false);onSelect(account.username)}
 function close(){setOpen(false);input.current?.focus()}
 return <div className="somnus-login-account" ref={root} onBlur={event=>{if(event.relatedTarget&&!root.current?.contains(event.relatedTarget as Node))setOpen(false)}}>
  <label htmlFor="somnus-username">账号</label>
  <div className="somnus-login-account-input"><span className="somnus-login-avatar" aria-hidden="true">{selected?.display_name?.slice(0,2)||username.slice(0,1).toUpperCase()||<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/></svg>}</span>
   <input ref={input} id="somnus-username" name="username" autoComplete="username" value={username} onChange={event=>{setOpen(false);onChange(event.target.value)}} disabled={disabled} minLength={3} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{2,63}" required autoFocus placeholder="输入账号" aria-expanded={open} aria-controls="somnus-recent-accounts" aria-haspopup="dialog" onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setIndex(event.key==='ArrowUp'?Math.max(0,accounts.length-1):0);setOpen(true)}else if(event.key==='Escape')close()}}/>
   {!!accounts.length&&<button type="button" className="somnus-login-account-toggle" aria-label="选择最近登录账号" aria-expanded={open} aria-controls="somnus-recent-accounts" disabled={disabled} onClick={()=>{setIndex(0);setOpen(value=>!value)}}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={open?'m6 15 6-6 6 6':'m6 9 6 6 6-6'}/></svg></button>}
  </div>
  <p className="somnus-login-account-caption" title={selected?.display_name}>{selected?.display_name||'\u00a0'}</p>
  {open&&<div className="somnus-login-recent" role="dialog" id="somnus-recent-accounts" aria-label="最近登录账号" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close()}else if(accounts.length&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();setIndex(value=>event.key==='Home'?0:event.key==='End'?accounts.length-1:(value+(event.key==='ArrowDown'?1:-1)+accounts.length)%accounts.length)}}}>
   <p>最近登录的账号</p>{accounts.length?<ul>{accounts.map((account,at)=><li key={account.username}><button type="button" ref={element=>{buttons.current[at]=element}} className="somnus-login-recent-select" disabled={disabled} aria-current={account.username===username?'true':undefined} onFocus={()=>setIndex(at)} onClick={()=>choose(account)}><span className="somnus-login-avatar" aria-hidden="true">{(account.display_name||account.username).slice(0,2)}</span><span><strong>{account.display_name||account.username}</strong><small>{account.username}</small></span></button><button type="button" className="somnus-login-recent-remove" disabled={disabled||Boolean(removing)} aria-label={'移除最近账号 '+account.username} onClick={async event=>{event.preventDefault();event.stopPropagation();setRemoving(account.username);const removed=await onRemove(account.username);setRemoving('');if(removed){setIndex(Math.min(at,Math.max(0,accounts.length-2)))}}}>{removing===account.username?'…':'×'}</button></li>)}</ul>:<p>暂无最近账号，请输入用户名登录。</p>}
   <small>仅本服务器 · 最多3个 · 不保存密码</small>
  </div>}
 </div>;
}
