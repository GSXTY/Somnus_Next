/** The plugin, rather than an ephemeral open menu row, owns confirmation lifetime. */
import {createElement} from 'react'
import {createActionConfirmation} from '../../../page_design/frontend/src/shared/ActionConfirmation'
import {deleteSelectedSession} from './request.mjs'
export const inject=['uiWorkspace','sessions','slots']
const LABEL='删除会话'
export function DeleteRow({sessionId,displayTitle,useMenuOpenState,workspaces,confirmation}){
 const [,setMenuOpen]=useMenuOpenState()
 if(!sessionId)return null
 const title=displayTitle||'未命名会话'
 const run=()=>{
  setMenuOpen(false)
  const accountKey=(window as any).__somnusGateState?.accountKey
  let retrySync
  void confirmation.confirm({title:'删除会话',description:`会话「${title}」将从列表移除，无法恢复。共享附件、原始 CSV 和检测批次将保留。`,confirmLabel:'删除会话',danger:true,timeoutMessage:()=>retrySync?'会话已删除，列表同步等待超时；重试只更新列表。':'操作结果尚未确认，请先核对会话列表后重试。',action:async({signal,isCurrent})=>{
   if(retrySync){await retrySync({signal,isCurrent});return}
   const result=await deleteSelectedSession({sessionId,fetch:window.fetch.bind(window),workspaces,signal,isCurrent,onCommitted:committed=>{if((window as any).__somnusGateState?.accountKey===accountKey)retrySync=committed.retrySync}})
   if(result.syncError){retrySync=result.retrySync;throw Error('会话已删除，列表同步失败。重试只更新列表，不会再次删除。')}
  }})
 }
 return createElement('button',{type:'button',role:'menuitem',onClick:event=>{event.stopPropagation();run()},style:{color:'var(--dsw-alias-state-error-primary, #b3261e)'}},LABEL)
}
export function apply(ctx){const workspaces=ctx.get('uiWorkspace');const confirmation=createActionConfirmation();ctx.effect(()=>()=>confirmation.dispose(),'Somnus delete confirmation owner');ctx.effect(()=>ctx.slots.inject('sidebar.workspaces.session.menu.item',()=>ctx.slots.register({name:'sidebar.workspaces.session.menu.item',id:'somnus-session-delete',order:90,label:()=>LABEL},props=>createElement(DeleteRow,{...props,workspaces,confirmation}))),'Somnus session delete menu row')}
