/** Minimal server-synchronized App source. No database or image connection occurs here. */
export const MOBILE_RECORD_FIELDS=['id','content','update_time','create_time'] as const;
export type MobileSourceRecord={id:string;content:string|null;update_time:string|null;create_time:string|null;};
