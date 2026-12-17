import {useCallback,useEffect,useRef,useState} from 'react';
import {feedbackApi,feedbackErrorMessage,type FeedbackOptions} from './feedbackApi';
type State={actor:string;status:'idle'|'loading'|'ready'|'error';options?:FeedbackOptions;canManage:boolean;error:string};
/** Exact actor owns every read and update; a new actor never renders the previous dictionary. */
export function useFeedbackOptions(enabled:boolean,actor:string,revision:number){
 const [state,setState]=useState<State>({actor:'',status:'idle',canManage:false,error:''}),currentActor=useRef(actor),epoch=useRef(0),control=useRef<AbortController>();currentActor.current=actor;
 const refresh=useCallback(async()=>{if(!enabled)return;const token=++epoch.current,abort=new AbortController();control.current?.abort();control.current=abort;setState({actor,status:'loading',canManage:false,error:''});try{const packet=await feedbackApi.options(abort.signal);if(!abort.signal.aborted&&token===epoch.current&&currentActor.current===actor)setState({actor,status:'ready',options:packet.options,canManage:packet.can_manage,error:''});}catch(failure){if(!abort.signal.aborted&&token===epoch.current&&currentActor.current===actor)setState({actor,status:'error',canManage:false,error:feedbackErrorMessage(failure)});}finally{if(control.current===abort)control.current=undefined;}},[enabled,actor]);
 useEffect(()=>{if(enabled)void refresh();else setState({actor,status:'idle',canManage:false,error:''});return()=>{epoch.current++;control.current?.abort();};},[refresh,enabled,actor,revision]);
 const adopt=useCallback((options:FeedbackOptions,canManage?:boolean)=>{if(actor===currentActor.current){epoch.current++;control.current?.abort();control.current=undefined;setState(previous=>previous.actor===actor?{...previous,options,status:'ready',error:'',canManage:typeof canManage==='boolean'?canManage:previous.canManage}:previous);}},[actor]);
 const visible=state.actor===actor?state:{actor,status:enabled?'loading':'idle',canManage:false,error:''} as State;
 return{options:visible.options,loading:visible.status==='loading',error:visible.error,canManage:visible.canManage,refresh,adopt};
}
