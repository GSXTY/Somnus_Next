import type {IssueFilters} from './feedbackApi';
/** Capability-safe request projection: the initial read must work on an older server. */
export function manualWorkflowFilters(filters:Partial<IssueFilters>,supported:boolean){return {handling_status:supported?filters.handling_status:undefined,followed:supported?filters.followed:undefined,backlog:supported?filters.backlog:undefined,assignee_id:supported?filters.assignee_id:filters.assignee_id==='me'?undefined:filters.assignee_id};}
