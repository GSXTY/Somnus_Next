import type {FeedbackEdit,IssueStatus} from './feedbackApi';
// In-memory drafts only. Changing accounts clears all private editor drafts.
let actor='';const details=new Map<string,FeedbackEdit>(),workflow=new Map<string,{pending?:IssueStatus;reason:string;expected_version?:number}>();
function scope(accountId:string){if(!accountId)return false;if(accountId!==actor){details.clear();workflow.clear();actor=accountId;}return Boolean(accountId);}
const clone=(value:FeedbackEdit):FeedbackEdit=>({...value,...(value.structured?{structured:{...value.structured}}:{})});
export function readFeedbackEditDraft(accountId:string,issueId:string){return scope(accountId)?clone(details.get(issueId)||{}):{};}
export function writeFeedbackEditDraft(accountId:string,issueId:string,value:FeedbackEdit){if(!scope(accountId))return;if(Object.keys(value).length)details.set(issueId,clone(value));else details.delete(issueId);}
export function readFeedbackWorkflowDraft(accountId:string,issueId:string){return scope(accountId)?{...(workflow.get(issueId)||{reason:''})}:{reason:''};}
export function writeFeedbackWorkflowDraft(accountId:string,issueId:string,value:{pending?:IssueStatus;reason:string;expected_version?:number}){if(!scope(accountId))return;if(value.pending||value.reason)workflow.set(issueId,{...value});else workflow.delete(issueId);}
