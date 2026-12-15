import {useCallback,useEffect,useRef,useState} from 'react';
import {AppServerError,appServerErrorText} from './serverAppFeedbackApi';
export type ServerSnapshot<T>={key:string;data?:T;pending:boolean;error:string;lastSuccessAt:number|null;failures:number};
export function beginServerSnapshot<T>(previous:ServerSnapshot<T>,key:string):ServerSnapshot<T>{return previous.key===key?{...previous,pending:true}:{key,pending:true,error:'',lastSuccessAt:null,failures:0};}
export function serverSnapshotIdentityFailure(error:unknown){return error instanceof AppServerError&&([401,403].includes(error.status||0)||['session_expired','not_authenticated','unauthorized','desktop_login_required','forbidden','settings_changed'].includes(error.code));}
export function failServerSnapshot<T>(previous:ServerSnapshot<T>,key:string,error:unknown):ServerSnapshot<T>{
 const invalidIdentity=serverSnapshotIdentityFailure(error);
 return {key,data:!invalidIdentity&&previous.key===key?previous.data:undefined,pending:false,error:appServerErrorText(error),lastSuccessAt:!invalidIdentity&&previous.key===key?previous.lastSuccessAt:null,failures:previous.key===key?previous.failures+1:1};
}
/** Same-scope reads retain the last server snapshot; identity failures never retain it. */
export function useServerAppSnapshot<T>(key:string,refresh:number,load:(signal:AbortSignal)=>Promise<T>){
 const [snapshot,setSnapshot]=useState<ServerSnapshot<T>>({key:'',pending:true,error:'',lastSuccessAt:null,failures:0});
 const request=useRef<{key:string;control:AbortController}>();
 useEffect(()=>{const control=new AbortController();request.current={key,control};setSnapshot(previous=>beginServerSnapshot(previous,key));void load(control.signal).then(data=>{if(!control.signal.aborted)setSnapshot({key,data,pending:false,error:'',lastSuccessAt:Date.now(),failures:0});}).catch(error=>{if(!control.signal.aborted)setSnapshot(previous=>failServerSnapshot(previous,key,error));});return()=>{control.abort();if(request.current?.control===control)request.current=undefined;};},[key,refresh,load]);
 const updateData=useCallback((update:(data:T)=>T)=>setSnapshot(previous=>previous.key===key&&previous.data?{...previous,data:update(previous.data)}:previous),[key]);
 const reject=useCallback((error:unknown)=>{if(serverSnapshotIdentityFailure(error)&&request.current?.key===key)request.current.control.abort();setSnapshot(previous=>previous.key===key?failServerSnapshot(previous,key,error):previous);},[key]);
 const current=snapshot.key===key;
 return {...snapshot,updateData,reject,data:current?snapshot.data:undefined,error:current?snapshot.error:'',lastSuccessAt:current?snapshot.lastSuccessAt:null,initialLoading:!current||snapshot.pending&&!snapshot.data,refreshing:current&&snapshot.pending&&Boolean(snapshot.data)};
}
