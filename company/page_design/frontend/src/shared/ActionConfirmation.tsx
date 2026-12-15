import {useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {Modal,Button} from '@deepseek-ai/dsh-client-ui-primitives';
import {createActionConfirmationController} from './actionConfirmation.mjs';
type Context={signal:AbortSignal;isCurrent():boolean};
export type ConfirmationOptions={title:string;description:string;confirmLabel:string;danger?:boolean;timeoutMs?:number;timeoutMessage?:string|(()=>string);action?(context:Context):void|Promise<void>;validate?():boolean};
export function createActionConfirmation(target:Window=window){
 const host=target.document.createElement('div');host.dataset.somnusActionConfirmation='';target.document.body.append(host);const root=createRoot(host);
 const controller=createActionConfirmationController({target,onState:state=>{root.render(<Modal open={Boolean(state)} title={state?.title||'确认操作'} description={state?.description} tone={state?.danger?'warning':undefined} closeLabel="取消" onClose={()=>controller.cancel()} footer={state&&<><Button variant="outline" type="button" data-modal-autofocus disabled={state.busy} onClick={()=>controller.cancel()}>取消</Button><Button variant="primary" type="button" style={state.danger?{backgroundColor:'var(--dsw-alias-state-error-primary,#b3261e)',color:'#fff'}:undefined} disabled={state.busy} onClick={()=>void controller.confirm()}>{state.busy?'处理中…':state.error?'核对后重试':state.confirmLabel}</Button></>}>{state?.error&&<p role="alert" style={{whiteSpace:'pre-wrap',color:'var(--dsw-alias-state-error-primary,#b3261e)'}}>{state.error}</p>}</Modal>);}});
 let disposed=false;
 return {confirm:(options:ConfirmationOptions)=>controller.open(options) as Promise<boolean>,dispose(){if(disposed)return;disposed=true;controller.dispose();queueMicrotask(()=>{root.unmount();host.remove();});}};
}
export function useActionConfirmation(scope=''){
 const ref=useRef<ReturnType<typeof createActionConfirmation>>();
 useEffect(()=>()=>{ref.current?.dispose();ref.current=undefined;},[scope]);
 return (options:ConfirmationOptions)=>{ref.current ||= createActionConfirmation();return ref.current.confirm(options);};
}
