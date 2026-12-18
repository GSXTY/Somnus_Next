export function sameFeedbackPreview(a,b){const normalize=value=>typeof value==='string'?value.trim().replace(/\s+/g,' '):'';const left=normalize(a);return Boolean(left)&&left===normalize(b);}
