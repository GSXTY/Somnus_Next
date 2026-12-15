import {TeamFeedback as ManualFeedbackWorkspace} from './FeedbackWorkspace';
import {ServerAppFeedback} from './ServerAppFeedback';
import {useFeedbackFilters,type FeedbackPage} from './feedbackNavigation';
/** App data always uses the server v1 namespace. Legacy storage is manual-only. */
export function TeamFeedback({initialPage='issues',manualOnly=false}:{initialPage?:FeedbackPage;manualOnly?:boolean}){
 const filters=useFeedbackFilters();
 return !manualOnly&&filters.source_group==='mobile_app'?<ServerAppFeedback initialPage={initialPage}/>:<ManualFeedbackWorkspace initialPage={initialPage} manualOnly/>;
}
