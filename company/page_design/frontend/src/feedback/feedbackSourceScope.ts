import type {CommonFilters} from './feedbackApi';
/** Each page has exactly one source scope, including the initial capability probe. */
export function feedbackSourceScope(filters:CommonFilters,manualOnly:boolean,_supported:boolean):Pick<CommonFilters,'source'|'source_group'> {
 return {source:undefined,source_group:!manualOnly&&filters.source_group==='mobile_app'?'mobile_app':'manual'};
}
