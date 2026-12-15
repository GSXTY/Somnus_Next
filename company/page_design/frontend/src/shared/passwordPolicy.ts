export const PASSWORD_MIN_CODEPOINTS = 6;
export const PASSWORD_MAX_CODEPOINTS = 128;
export function isValidPasswordLength(value:string){const count=Array.from(value).length;return count>=PASSWORD_MIN_CODEPOINTS&&count<=PASSWORD_MAX_CODEPOINTS;}
