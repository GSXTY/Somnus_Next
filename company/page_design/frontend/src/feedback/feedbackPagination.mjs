/** Fixed-size feedback pages. Tokens preserve first/last and the current neighbourhood. */
export const APP_FEEDBACK_PAGE_SIZE=20
export function feedbackPageCount(total){return Math.min(5001,Math.max(1,Math.ceil(Math.max(0,total)/APP_FEEDBACK_PAGE_SIZE)))}
export function feedbackPageTokens(current,totalPages){
 const last=Math.max(1,totalPages),page=Math.min(last,Math.max(1,current)),values=new Set([1,last,page-1,page,page+1])
 if(page<=2)values.add(3)
 if(page>=last-1)values.add(last-2)
 const numbers=[...values].filter(value=>value>=1&&value<=last).sort((a,b)=>a-b),result=[]
 for(const value of numbers){const previous=result.at(-1);if(typeof previous==='number'&&value-previous>1)result.push('gap-'+previous);result.push(value)}
 return result
}
export function feedbackJumpPage(value,totalPages){if(!/^[1-9]\d{0,8}$/.test(value.trim()))return null;const page=Number(value);return Number.isSafeInteger(page)&&page>=1&&page<=totalPages?page:null}
