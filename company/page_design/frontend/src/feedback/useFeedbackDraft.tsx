import {useActionConfirmation} from '../shared/ActionConfirmation';
import {useEffect,useRef,useState} from 'react';
import {readLocalFeedbackDraft,saveLocalFeedbackDraft,deleteLocalFeedbackDraft,validDraftScope,type DraftRecord} from './feedbackDraftStorage';
export function useFeedbackDraft<T>({scope,key,value,empty,onRestore,onDiscard,beforeDiscard,discardDescription,redundant}:{scope:string;key:string;value:T;empty:boolean;onRestore(value:T,isCurrent:()=>boolean):void|Promise<void>;onDiscard?():void;beforeDiscard?(signal?:AbortSignal):Promise<void>;discardDescription?:string;redundant?(saved:T,current:T):boolean}){
 const [candidate,setCandidate]=useState<DraftRecord>(),[ready,setReady]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false),[busy,setBusy]=useState(false),[bad,setBad]=useState(false);
 const live=useRef(true),identity=useRef(''),generation=useRef(0),serial=useRef(Promise.resolve()),current=useRef(value),accepted=useRef(false),emptyRef=useRef(empty),clearedFingerprint=useRef<string>();current.current=value;emptyRef.current=empty;
 const confirm=useActionConfirmation(scope+':'+key);
 const discardLock=useRef(false);
 const name=scope+':'+key;if(identity.current!==name){identity.current=name;generation.current++;accepted.current=false;clearedFingerprint.current=undefined;}const fingerprint=JSON.stringify(value,(_key,item)=>typeof Blob!=='undefined'&&item instanceof Blob?{bytes:item.size,type:item.type,name:(item as File).name}:item);
 const guard=()=>{const epoch=generation.current;return()=>live.current&&identity.current===name&&generation.current===epoch;};
 function enqueue(operation:()=>Promise<void>){const task=serial.current.catch(()=>{}).then(operation);serial.current=task;return task;}
 useEffect(()=>{live.current=true;const isCurrent=guard();setReady(false);accepted.current=false;setCandidate(undefined);setBad(false);setError('');if(!validDraftScope(scope)){setError('当前服务未支持重启草稿恢复。');setReady(true);return()=>{live.current=false;generation.current++;};}void readLocalFeedbackDraft(scope,key).then(row=>{if(!isCurrent())return;if(row&&redundant?.(row.data as T,current.current)){void enqueue(()=>deleteLocalFeedbackDraft(scope,key)).catch(()=>{});accepted.current=true;setReady(true);}else if(row)setCandidate(row);else{accepted.current=true;setReady(true);}}).catch(failure=>{if(isCurrent()){setError(String(failure.message||failure));setBad(true);}});return()=>{live.current=false;generation.current++;};},[scope,key]);
 async function flush(override?:T){const isCurrent=guard();if(!isCurrent())throw Error('草稿会话已结束。');if(!validDraftScope(scope))throw Error('当前服务未支持重启草稿恢复，请升级后保存。');if(!accepted.current)throw Error('请先恢复或丢弃已有草稿。');const snapshot=override===undefined?current.current:override;clearedFingerprint.current=undefined;await enqueue(()=>saveLocalFeedbackDraft(scope,key,snapshot));if(!isCurrent())throw Error('账号或服务器已切换，旧草稿操作已停止。');setSaved(true);setError('');}
 useEffect(()=>{if(!ready||!accepted.current)return;setSaved(false);const isCurrent=guard(),snapshot=value;const timer=setTimeout(()=>{if(clearedFingerprint.current===fingerprint)return;void (empty?enqueue(()=>deleteLocalFeedbackDraft(scope,key)):flush(snapshot)).catch(failure=>{if(isCurrent())setError(String(failure.message||failure));});},350);return()=>clearTimeout(timer);},[fingerprint,empty,ready,scope,key]);
 // Flush the last visible edit when this editor closes. Native scope headers fail closed on logout/switch.
 useEffect(()=>()=>{if(accepted.current&&validDraftScope(scope)&&JSON.stringify(current.current,(_key,item)=>typeof Blob!=='undefined'&&item instanceof Blob?{bytes:item.size,type:item.type,name:(item as File).name}:item)!==clearedFingerprint.current){const snapshot=current.current,wasEmpty=emptyRef.current;void enqueue(()=>wasEmpty?deleteLocalFeedbackDraft(scope,key):saveLocalFeedbackDraft(scope,key,snapshot)).catch(()=>{});}},[scope,key]);
 async function restore(){if(!candidate||busy)return;const isCurrent=guard();setBusy(true);try{if(!isCurrent())return;await onRestore(candidate.data as T,isCurrent);if(!isCurrent())return;accepted.current=true;setCandidate(undefined);setReady(true);setBad(false);setError('');}catch(failure){if(isCurrent()){setError(String((failure as Error).message||failure));setBad(true);}}finally{if(isCurrent())setBusy(false);}}
 async function discard(){
  if(busy||discardLock.current)return false;
  const isCurrent=guard();let committed=false;
  return confirm({title:'丢弃草稿',description:discardDescription||'丢弃本机未提交草稿？草稿正文和未提交截图将移除，不影响服务器已保存的反馈。',confirmLabel:'丢弃草稿',danger:true,action:async({signal,isCurrent:confirmationCurrent})=>{
   if(!isCurrent()||!confirmationCurrent())throw new DOMException('操作已停止','AbortError');
   if(discardLock.current)throw Error('上次草稿操作仍在结束，请稍后核对并重试。');
   discardLock.current=true;setBusy(true);
   const previousAccepted=accepted.current,previousCleared=clearedFingerprint.current;accepted.current=false;
   try{
    if(!committed){
     if(beforeDiscard){await beforeDiscard(signal);if(!isCurrent()||!confirmationCurrent()){if(isCurrent()){accepted.current=previousAccepted;clearedFingerprint.current=previousCleared;}return;}}
     await enqueue(()=>deleteLocalFeedbackDraft(scope,key,{signal,errorHandled:true}));
     committed=true;
     clearedFingerprint.current=JSON.stringify(current.current,(_key,item)=>typeof Blob!=='undefined'&&item instanceof Blob?{bytes:item.size,type:item.type,name:(item as File).name}:item);
    }
    accepted.current=true;
    if(!isCurrent())return;
    setCandidate(undefined);setReady(true);setBad(false);setError('');
    if(confirmationCurrent())onDiscard?.();
   }catch(failure){if(isCurrent()){if(!committed){accepted.current=previousAccepted;clearedFingerprint.current=previousCleared;}setError(String((failure as Error).message||failure));}throw failure;}
   finally{discardLock.current=false;if(isCurrent())setBusy(false);}
  }});
 }

 async function clear(options?:{continueEditing?:boolean;signal?:AbortSignal;errorHandled?:boolean}){const isCurrent=guard(),wasAccepted=accepted.current,wasCleared=clearedFingerprint.current;accepted.current=false;const previous=JSON.stringify(current.current,(_key,item)=>typeof Blob!=='undefined'&&item instanceof Blob?{bytes:item.size,type:item.type,name:(item as File).name}:item);clearedFingerprint.current=previous;try{await enqueue(()=>deleteLocalFeedbackDraft(scope,key,options));if(isCurrent()){accepted.current=options?.continueEditing===true;setSaved(false);setError('');}}catch(failure){if(isCurrent()){accepted.current=wasAccepted;clearedFingerprint.current=wasCleared;}throw failure;}}
 const notice=(candidate||bad)?<section className="fb-notice" role="status"><strong>{candidate?'发现上次未完成草稿':'草稿无法恢复'}</strong><p>{error||'请选择恢复或丢弃，尚未执行提交。'}</p>{candidate&&<button className="fb-button" disabled={busy} onClick={()=>void restore()}>恢复草稿</button>}<button className="fb-button" disabled={busy} onClick={()=>void discard()}>丢弃草稿</button></section>:error?<p className="fb-error" role="alert">{error}</p>:saved?<small className="fb-draft-saved" role="status">草稿已保存到本机</small>:null;
 return {notice,blocked:busy||!ready||Boolean(candidate)||bad,flush,clear,discard};
}
