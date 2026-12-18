import { AccountReadyBoundary } from '../../somnus-login/src/AccountReadyBoundary';
import { resetFeedbackAccountState } from '../../../page_design/frontend/src/feedback/feedbackNavigation';
import { lazy, Suspense, useEffect } from 'react';
import {registerFeedbackChatCards,registerFeedbackBatchTail} from './FeedbackChatDraftCard';
import { installFeedbackNavigation, type FeedbackPage } from '../../../page_design/frontend/src/feedback/feedbackNavigation';
import feedbackCss from '../../../page_design/frontend/src/feedback/feedback.css';
declare const __SOMNUS_LOCAL_FEEDBACK_TEST__:boolean;
const localDesktopTest=typeof __SOMNUS_LOCAL_FEEDBACK_TEST__!=='undefined'&&__SOMNUS_LOCAL_FEEDBACK_TEST__;
export { openFeedbackIssues, useFeedbackFilters } from '../../../page_design/frontend/src/feedback/feedbackNavigation';

export const FEEDBACK_PANELS = {
  dashboard: 'somnus-feedback-dashboard',
  issues: 'somnus-feedback-issues',
  legacy: 'somnus-team-feedback',
} as const;
export const loadFeedbackPage = () => import('../../../page_design/frontend/src/feedback/TeamFeedback')
  .then(module => ({ default: module.TeamFeedback }));
const Feedback = lazy(loadFeedbackPage);

type Slots = {
  inject(name:string, setup:()=>()=>void):()=>void;
  register(options:Record<string,unknown>,component:(props:any)=>any):()=>void;
};
type Context = {
  slots:Slots;
  inject(dependencies:string[],setup:(scope:any)=>void):void;
  effect(setup:()=>void|(()=>void),label?:string):()=>void;
};

/** Page-scoped, reference-counted styles; never writes body/html/global tokens. */
export function retainFeedbackStyles():()=>void {
  if(typeof document==='undefined'||!document.head)return()=>{};
  let style=document.head.querySelector<HTMLStyleElement>('style[data-somnus-feedback-plugin="styles"]');
  if(!style){
    style=document.createElement('style');
    style.setAttribute('data-somnus-feedback-plugin','styles');
    document.head.appendChild(style);
  }
  style.textContent='.somnus-feedback-plugin { display:flex; flex:1 1 auto; width:100%; height:100%; min-width:0; min-height:0; overflow:hidden; }\n.somnus-feedback-plugin {\n'+feedbackCss+'\n}';
  style.setAttribute('data-somnus-feedback-users',String(Number(style.getAttribute('data-somnus-feedback-users')||0)+1));
  let released=false;
  return()=>{
    if(released)return;released=true;
    const users=Math.max(0,Number(style!.getAttribute('data-somnus-feedback-users')||1)-1);
    if(users===0)style!.remove();
    else style!.setAttribute('data-somnus-feedback-users',String(users));
  };
}

function FeedbackPanel({page}:{page:FeedbackPage}) {
  useEffect(retainFeedbackStyles,[]);
  return <div className="somnus-feedback-plugin" style={localDesktopTest?{flexDirection:'column'}:undefined}>
    {localDesktopTest&&<div role="note" aria-label="反馈模块测试版" style={{padding:'11px 22px',background:'#edf4df',borderBottom:'1px solid #d7e5c6',color:'#547342',fontSize:14,lineHeight:1.7,flexShrink:0}}><strong>反馈模块 · 测试版</strong></div>}
    <Suspense fallback={<p role="status">{'\u6b63\u5728\u52a0\u8f7d\u56e2\u961f\u53cd\u9988\u2026'}</p>}>
    <Feedback initialPage={page}/>
  </Suspense></div>;
}
export function FeedbackOverview(){return <AccountReadyBoundary><FeedbackPanel page="dashboard"/></AccountReadyBoundary>;}
export function FeedbackIssues(){return <AccountReadyBoundary><FeedbackPanel page="issues"/></AccountReadyBoundary>;}

function Icon({size=20,dashboard=false}:{size?:number;dashboard?:boolean}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    {dashboard?<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/>
      <rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17h7M17.5 14v7"/></>:
      <><path d="M4 5h16v12H9l-5 4V5Z"/><path d="M8 9h8M8 13h5"/></>}
  </svg>;
}

export const inject=['slots'];
export function apply(ctx:Context):void {
  ctx.effect(()=>{ window.addEventListener('somnus:account-changing',resetFeedbackAccountState); return()=>window.removeEventListener('somnus:account-changing',resetFeedbackAccountState); },'feedback account handoff isolation');
  ctx.effect(()=>registerFeedbackChatCards(ctx),'somnus-feedback: chat draft review');
  ctx.inject(['uiConversation'],scope=>{ctx.effect(()=>registerFeedbackBatchTail(scope),'somnus-feedback: persistent batch review entry');});
  for(const [id,label,order,component] of [
    [FEEDBACK_PANELS.dashboard,'\u53cd\u9988\u603b\u89c8',-29,FeedbackOverview],
    [FEEDBACK_PANELS.issues,'\u53cd\u9988\u660e\u7ec6',-28,FeedbackIssues],
  ] as const){
    ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:id},component));
    ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id,order,label:()=>label},
      ({size}:{size:number})=><Icon size={size} dashboard={id===FEEDBACK_PANELS.dashboard}/>));
  }
  // Stable legacy links remain valid, without a third visible menu item.
  ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:FEEDBACK_PANELS.legacy},FeedbackIssues));
  // The callback and filter store must live in this plugin's same bundle as
  // TeamFeedback. A separate core bundle has a different module singleton.
  ctx.inject(['layout'],scope=>{
    const layout=typeof scope.get==='function'?scope.get('layout'):scope.layout;
    if(!layout)return;
    ctx.effect(()=>installFeedbackNavigation(page=>layout.selectPanel(FEEDBACK_PANELS[page])),
      'somnus-feedback-plugin: page navigation');
  });
}
