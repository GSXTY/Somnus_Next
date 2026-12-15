import {isValidPasswordLength} from '../shared/passwordPolicy';
export type AccountUser={id:string;username:string;display_name:string;role:'admin'|'member';active:boolean};
export type AccountConnection={url:string;token_saved:boolean;certificate_name:string;certificate_sha256:string;auth_mode?:'account'|'legacy';data_routing_enabled?:boolean;
 data_routing?:{sql_enabled:boolean|null;sql_proposal_enabled:boolean|null;dashboard_enabled?:boolean|null;code:string;checked_at:number|null};
 account?:{authenticated:boolean;needs_login:boolean;user?:AccountUser;expires_at?:number};logout_remote_confirmed?:boolean;
 last_test:null|{online:boolean;code:string;version?:string;sql_enabled?:boolean;deep_analysis_enabled?:boolean}};
export class AccountRequestError extends Error{constructor(public code:string,message:string,public status?:number){super(message);}}
export function accountIdentityKey(value?:AccountConnection){return JSON.stringify([value?.url||'',value?.auth_mode||'account',value?.certificate_sha256||'',value?.account?.authenticated===true,value?.account?.user?.id||'',value?.account?.user?.role||'',value?.account?.user?.active===true]);}
export function accountIdentityFailure(error:unknown){return error instanceof AccountRequestError&&([401,403].includes(error.status||0)||['unauthorized','session_expired','forbidden','settings_changed','not_authenticated','desktop_login_required'].includes(error.code));}
export function accountUncertainWrite(error:unknown){return error instanceof AccountRequestError&&(['request_timeout','timeout','connection_failed','invalid_response'].includes(error.code)||(error.status||0)>=500);}
export function accountPasswordErrors(current:string,next:string,confirmation:string){return{
 current:current?'':'请输入当前密码',
 next:isValidPasswordLength(next)?'':'新密码须为 6–128 个字符',
 confirmation:confirmation?(confirmation===next?'':'两次输入的新密码不一致'):'请再次输入新密码',
};}
export function accountCreateErrors(username:string,password:string){return{
 username:/^[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$/.test(username)?'':'用户名须为 3–64 位字母、数字或 _.-，并以字母或数字开头',
 password:isValidPasswordLength(password)?'':'初始密码须为 6–128 个字符',
};}
export function filterAccountMembers(rows:AccountUser[],query:string){const text=query.trim().toLocaleLowerCase();return text?rows.filter(row=>[row.username,row.display_name].some(value=>value.toLocaleLowerCase().includes(text))):rows;}
export function accountTime(value?:number|null){if(typeof value!=='number'||!Number.isFinite(value))return '';const date=new Date(value*1000);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(date):'';}

export function validAccountMembers(value:unknown):value is AccountUser[]{return Array.isArray(value)&&value.length<=1000&&value.every(row=>row&&typeof row==='object'&&typeof row.id==='string'&&Boolean(row.id)&&typeof row.username==='string'&&typeof row.display_name==='string'&&['admin','member'].includes(row.role)&&typeof row.active==='boolean')&&new Set(value.map(row=>row.id)).size===value.length;}
