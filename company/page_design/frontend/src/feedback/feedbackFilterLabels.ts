type NamedPerson={id:string;display_name?:string;username?:string};
export function feedbackAssigneeFilterLabel(value:string,people:readonly (NamedPerson|null|undefined)[]=[]){if(value==='unassigned')return '未分配';if(value==='me')return '我';const person=people.find(person=>person?.id===value),name=person?.display_name?.trim()||person?.username?.trim();return name||'已选负责人';}
