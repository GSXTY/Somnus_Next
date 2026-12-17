export const feedbackOptionLabels={product_models:'产品型号',firmware_versions:'固件版本',issue_types:'问题类型',modules:'问题模块',customer_tiers:'客户等级'}
export function validFeedbackOptionsPacket(packet){return packet&&typeof packet.can_manage==='boolean'&&packet.options&&Object.keys(feedbackOptionLabels).every(key=>Array.isArray(packet.options[key])&&packet.options[key].length<=100&&packet.options[key].every(value=>typeof value==='string'&&value.trim()===value&&value.length>0&&[...value].length<=80)&&new Set(packet.options[key]).size===packet.options[key].length)}
export function feedbackChoiceValidation(options,product,detail){
 if(!options)return '常用选项尚未读取，请先重新读取选项。'
 if(!options.issue_types.length)return '问题类型尚未配置，请联系管理员配置后提交。'
 const selected={product_models:product,firmware_versions:detail.firmware_version,issue_types:detail.issue_type,modules:detail.module||'',customer_tiers:detail.customer_tier}
 if(!selected.issue_types?.trim())return '请选择问题类型。'
 for(const [key,value] of Object.entries(selected))if(value&&!options[key].includes(value))return `${feedbackOptionLabels[key]}已停用或不在当前选项中，请重新选择；选填项也可留空。`
 return ''
}
