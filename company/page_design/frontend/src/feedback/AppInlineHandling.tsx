import {FeedbackProcessingForm} from './FeedbackProcessingForm';
import type {HandlingSubject,HandlingPanelTransport} from './AppHandlingPanel';
import {useEffect,useRef,useState} from 'react';
import {validHandlingRecord,workflowAvailable,type AppHandlingRecord,type AppWorkflowContext,type HandlingMutation} from './appHandlingTypes';
import {AppServerError,serverAppFeedbackApi,type AppServerItem,type AppServerPage} from './serverAppFeedbackApi';

export function appRowWorkflowAvailable(context:AppWorkflowContext,item:HandlingSubject){
 return workflowAvailable(context)&&validHandlingRecord(item.handling);
}
export function appRowCanHandle(context:AppWorkflowContext,item:HandlingSubject,action:'claim'|'follow_up'|'resolve'){
 return appRowWorkflowAvailable(context,item)&&/^[a-f0-9]{64}$/.test(item.source.source_hash||'')&&(action==='resolve'?item.handling!.permissions.can_transition===true&&item.handling!.allowed_statuses.includes('resolved'):item.handling!.permissions[action==='claim'?'can_claim':'can_note']===true);
}
/** Preserve newer snapshots and their original content while applying a confirmed row read. */
export function mergeAppHandlingRow(page:AppServerPage,item:AppServerItem,scope:string,baseHash:string):AppServerPage{
 if(page.viewer_scope!==scope)return page;
 return {...page,items:page.items.map(current=>{
  if(current.id!==item.id)return current;
  if((current.handling?.version??-1)>(item.handling?.version??-1))return current;
  if(current.source.source_hash!==baseHash&&current.source.source_hash!==item.source.source_hash)return current;
  return item;
 })};
}
type InlineSubject=HandlingSubject&{source_id?:string};
type RowSession={busy:boolean;noteOpen:boolean;note:string;resolutionOpen:boolean;resolution:string;base?:{version:number;hash:string};pending?:HandlingMutation;uncertain:boolean;absent:boolean;conflict:boolean;latest?:InlineSubject;message:string;confirmedStale:boolean;completedVersion?:number};
const sessions=new Map<string,RowSession>();
function sessionFor(key:string){let value=sessions.get(key);if(!value){value={busy:false,noteOpen:false,note:'',resolutionOpen:false,resolution:'',uncertain:false,absent:false,conflict:false,message:'',confirmedStale:false};sessions.set(key,value);}return value;}
const identityError=(error:unknown)=>error instanceof AppServerError&&([401,403].includes(error.status||0)||['settings_changed','session_expired','not_authenticated','unauthorized'].includes(error.code));
export function AppInlineHandling<T extends InlineSubject=AppServerItem>({item,context,scopeKey,onLatest,onRefresh,onConfirmed,onIdentityLost,onDetails,sourceNamespace='app',limits={note:4000,resolution:4000},transport=serverAppFeedbackApi as unknown as HandlingPanelTransport<T>}:{item:T;context:AppWorkflowContext;scopeKey:string;onLatest(item:T,baseHash:string):void;onRefresh():void;onConfirmed(message:string):void;onIdentityLost(error:unknown):void;onDetails():void;sourceNamespace?:'app'|'manual';limits?:{note:number;resolution:number};transport?:HandlingPanelTransport<T>}){
 const key=sourceNamespace+':'+scopeKey+':'+item.id,[session]=useState(()=>sessionFor(key)),[,redraw]=useState(0),alive=useRef(true),itemRef=useRef(item);
 itemRef.current=item;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const change=(patch:Partial<RowSession>)=>{Object.assign(session,patch);if(alive.current)redraw(value=>value+1);};
 const effective=session.latest&&(session.latest.handling?.version??-1)>(item.handling?.version??-1)?session.latest as T:item;
 const snapshotFresh=session.completedVersion===undefined||(effective.handling?.version??-1)>=session.completedVersion;
 const hasScope=Boolean(scopeKey),claim=hasScope&&snapshotFresh&&!session.confirmedStale&&appRowCanHandle(context,effective,'claim'),note=hasScope&&snapshotFresh&&!session.confirmedStale&&appRowCanHandle(context,effective,'follow_up'),resolve=hasScope&&snapshotFresh&&!session.confirmedStale&&appRowCanHandle(context,effective,'resolve');
 function notifyIdentity(error:unknown){if(identityError(error)){change({pending:undefined,uncertain:false});if(alive.current)onIdentityLost(error);return true;}return false;}
 async function readLatest(){
  const latest=await transport.item(item.id);
  if(!alive.current)return latest;
  if(latest.viewer_scope&&latest.viewer_scope!==scopeKey){throw new AppServerError('settings_changed','Account changed',401);}
  change({latest});onLatest(latest,session.pending?.expected_source_hash||session.base?.hash||itemRef.current.source.source_hash||'');return latest;
 }
 async function finish(handling:AppHandlingRecord){
  const baseHash=session.pending?.expected_source_hash||itemRef.current.source.source_hash||'';const completedAction=session.pending?.action,completedStatus=session.pending?.status;
  change({pending:undefined,uncertain:false,absent:false,conflict:false,base:undefined,note:'',noteOpen:false,resolution:'',resolutionOpen:false,latest:undefined,message:'操作已保存。',confirmedStale:false,completedVersion:handling.version});
  if(!alive.current)return;
  const current=itemRef.current;
  onLatest({...current,handling},baseHash);
  try{await readLatest();if(!alive.current)return;onConfirmed(completedAction==='claim'?'已领取并开始跟进。':completedStatus==='resolved'?'已标记解决，解决说明已保存。':'跟进说明已保存。');}
  catch(error){if(notifyIdentity(error))return;change({confirmedStale:true,message:'操作已保存，最新状态暂未读取，请刷新。'});onConfirmed('操作已保存，最新状态暂未读取。');}
  if(alive.current)onRefresh();
 }
 async function lookup(){
  const pending=session.pending;if(!pending)return;
  try{const result=await transport.handlingOperation(item.id,pending.operation_id);if(alive.current)await finish(result.handling);else change({pending:undefined,uncertain:false,note:'',noteOpen:false,resolution:'',resolutionOpen:false,message:'操作已保存。',completedVersion:result.handling.version});}
  catch(error){if(!alive.current)return;if(notifyIdentity(error))return;if(error instanceof AppServerError&&error.status===404)change({uncertain:true,absent:true,message:'暂未查到本次保存。可再次核对，或按原操作编号重试。'});else change({uncertain:true,absent:false,message:'尚未确认保存结果，请核对本次操作，勿重复发起新操作。'});}
 }
 async function perform(body:HandlingMutation){
  if(session.busy)return;change({busy:true,pending:body,message:'',uncertain:false,absent:false});
  try{const result=await transport.handling(item.id,body);await finish(result.handling);}
  catch(error){
   if(!alive.current){change({uncertain:true});return;}
   if(notifyIdentity(error))return;
   if(error instanceof AppServerError&&error.status===409){
    change({pending:undefined,uncertain:false,conflict:true,latest:undefined,message:'记录或原文已更新，本次未保存。请核对最新状态，输入已保留。'});
    try{await readLatest();}catch(readError){if(!notifyIdentity(readError))change({message:'本次未保存，最新记录暂未读取。输入已保留，请重新读取。'});}
    if(alive.current)onRefresh();
   }else if(error instanceof AppServerError&&[400,404,422].includes(error.status||0))change({pending:undefined,message:'本次未保存，请检查输入或刷新记录后再试。'});
   else {change({uncertain:true,message:'保存结果尚未确认，正在核对本次操作…'});await lookup();}
  }finally{change({busy:false});}
 }
 function submit(action:'claim'|'follow_up'|'resolve'){
  const current=session.latest&&(session.latest.handling?.version??-1)>(itemRef.current.handling?.version??-1)?session.latest as T:itemRef.current;
  const fresh=session.completedVersion===undefined||(current.handling?.version??-1)>=session.completedVersion;
  if(session.busy||session.pending||session.conflict||!scopeKey||session.confirmedStale||!fresh||!appRowCanHandle(context,current,action))return;
  if(action==='follow_up'&&(!session.note.trim()||session.note.length>limits.note))return;
  if(action==='resolve'&&(!session.resolution.trim()||session.resolution.length>limits.resolution))return;
  const base=session.base?session.base:{version:current.handling!.version,hash:current.source.source_hash!};
  const body:HandlingMutation={action:action==='resolve'?'update':action,operation_id:crypto.randomUUID(),expected_version:base.version,expected_source_hash:base.hash,...(action==='follow_up'?{note:session.note.trim()}:action==='resolve'?{status:'resolved' as const,resolution:session.resolution.trim()}:{})};
  void perform(body);
 }
 function openEditor(kind:'follow_up'|'resolve'){
  if(session.busy||session.pending)return;
  if(kind==='resolve'&&session.note.trim()){change({noteOpen:true,resolutionOpen:false,message:'有未保存的跟进说明，请先保存，或明确放弃草稿后再标记解决。'});return;}
  if(kind==='follow_up'&&session.resolution.trim()){change({resolutionOpen:true,noteOpen:false,message:'有未保存的解决说明，请先保存，或明确放弃草稿后再添加跟进。'});return;}
  change({noteOpen:kind==='follow_up'?!session.noteOpen:false,resolutionOpen:kind==='resolve'?!session.resolutionOpen:false,base:session.base&&(session.note||session.resolution)?session.base:{version:itemRef.current.handling!.version,hash:itemRef.current.source.source_hash!},message:''});
 }
 async function checkAgain(){if(session.busy)return;change({busy:true});try{await lookup();}finally{change({busy:false});}}
 async function refreshLatest(){if(session.busy)return;change({busy:true});try{await readLatest();change({confirmedStale:false,message:session.conflict?'已读取最新记录，请核对后继续。':'已读取最新状态。'});onRefresh();}catch(error){if(!notifyIdentity(error))change({message:'暂未读取到最新记录，请稍后重试。'});}finally{change({busy:false});}}
 return <div className="fb-app-inline-handling" aria-busy={session.busy} aria-label={'处理反馈 '+item.source_id}>
  {session.busy&&<span className="fb-inline-handling-message" role="status" aria-live="polite">{session.uncertain?'正在核对保存结果…':session.pending?.action==='claim'?'正在领取并开始跟进…':session.pending?'正在保存跟进…':'正在更新状态…'}</span>}
  {!session.pending&&!session.conflict&&claim&&<button type="button" className="fb-button fb-inline-claim" disabled={session.busy} onClick={()=>submit('claim')}>{session.busy?'保存中…':'领取并跟进'}</button>}
  {!session.pending&&!session.conflict&&note&&!claim&&<button type="button" className="fb-link" disabled={session.busy} aria-expanded={session.noteOpen} onClick={()=>openEditor('follow_up')}>添加跟进</button>}
  {!session.pending&&!session.conflict&&resolve&&<button type="button" className="fb-link fb-resolve-action" disabled={session.busy} aria-expanded={session.resolutionOpen} onClick={()=>openEditor('resolve')}>标记已解决</button>}
  {session.noteOpen&&<FeedbackProcessingForm dialog reference={item.source_id||item.id.slice(0,8)} notice={session.message} pending={Boolean(session.pending)} kind="follow_up" value={session.note} limit={limits.note} busy={session.busy} disabled={session.conflict||!note||Boolean(session.pending)} onChange={value=>change({note:value})} onSubmit={()=>submit('follow_up')} onCancel={()=>change({noteOpen:false})}/>}
  {session.resolutionOpen&&<FeedbackProcessingForm dialog reference={item.source_id||item.id.slice(0,8)} notice={session.message} pending={Boolean(session.pending)} kind="resolve" value={session.resolution} limit={limits.resolution} busy={session.busy} disabled={session.conflict||!resolve||Boolean(session.pending)} onChange={value=>change({resolution:value})} onSubmit={()=>submit('resolve')} onCancel={()=>change({resolutionOpen:false})}/>}
  {session.pending&&session.uncertain&&<div className="fb-inline"><button type="button" className="fb-link" disabled={session.busy} onClick={()=>void checkAgain()}>核对本次保存结果</button>{session.absent&&<button type="button" className="fb-link" disabled={session.busy||!appRowCanHandle(context,item,session.pending.action==='claim'?'claim':session.pending.status==='resolved'?'resolve':'follow_up')} onClick={()=>{if(session.pending)void perform(session.pending);}}>按原编号重试</button>}</div>}
  {session.conflict&&<div>{session.latest?<button type="button" className="fb-link" disabled={session.busy} onClick={()=>{const latest=session.latest!;change({conflict:false,base:{version:latest.handling!.version,hash:latest.source.source_hash!},message:'已采用最新记录，请再次确认操作。'});}}>已核对最新状态，继续</button>:<button type="button" className="fb-link" disabled={session.busy} onClick={()=>void refreshLatest()}>重新读取最新记录</button>}</div>}
  {session.confirmedStale&&<button type="button" className="fb-link" disabled={session.busy} onClick={()=>void refreshLatest()}>重新读取最新状态</button>}
  {!session.pending&&(session.note||session.resolution)&&<button type="button" className="fb-link fb-caution" disabled={session.busy} onClick={()=>change({note:'',resolution:'',noteOpen:false,resolutionOpen:false,base:undefined,message:'未保存草稿已放弃，已保存记录未改变。'})}>放弃未保存草稿</button>}
  {session.message&&<p className="fb-inline-handling-message" role="status" aria-live="polite">{session.message}</p>}
  <button type="button" className="fb-link" onClick={onDetails}>查看 / 处理详情</button>
 </div>;
}
