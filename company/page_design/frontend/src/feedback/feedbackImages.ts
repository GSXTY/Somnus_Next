export const IMAGE_LIMIT = 10;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export type DraftImage = { id: string; file: File; url: string };
export function feedbackIntentId() { return crypto.randomUUID(); }

export async function validateScreenshot(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('仅支持 PNG、JPEG、WebP 截图。');
  if (!file.size || file.size > IMAGE_MAX_BYTES) throw new Error('每张截图须非空且不超过5MiB。');
  const data = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const match = file.type === 'image/png' ? [137,80,78,71,13,10,26,10].every((n,i)=>data[i]===n)
    : file.type === 'image/jpeg' ? data[0]===255 && data[1]===216 && data[2]===255
    : String.fromCharCode(...data.slice(0,4))==='RIFF' && String.fromCharCode(...data.slice(8,12))==='WEBP';
  if (!match) throw new Error('图片格式与文件内容不符，请选择有效截图。');
}

/** Idempotency belongs to a submission intent, never to a render or a retry. */
export type UploadAttempt = { clientId: string; issueId?: string; sourceDuplicate?:boolean;uploadedIds: Set<string> };
export function newUploadAttempt(): UploadAttempt { return { clientId: feedbackIntentId(), uploadedIds: new Set() }; }
export async function submitWithImages<T>(attempt: UploadAttempt, body: T, images: DraftImage[], transport: {
  create(body: T & { client_id: string }): Promise<{ issue: {id: string};source_duplicate?:boolean }>;
  upload(issueId: string, image: DraftImage, position: number): Promise<unknown>;
  active?(): boolean;
}, progress?: () => void|Promise<void>) {
  const check=()=>{if(transport.active?.()===false)throw new DOMException('提交窗口已收起，草稿仍保留。','AbortError');};
  check();
  if (!attempt.issueId) {
    const result = await transport.create({ ...body, client_id: attempt.clientId });
    attempt.issueId = result.issue.id;
    attempt.sourceDuplicate = result.source_duplicate===true;
    check();
    await progress?.();
  }
  // A source duplicate belongs to another reviewed submission, not this upload intent.
  // Never attach new screenshots to it; ordinary created:false retries still resume.
  if(attempt.sourceDuplicate)return attempt.issueId;
  for (let position=0; position<images.length; position++) {
    check();
    const image = images[position];
    if (attempt.uploadedIds.has(image.id)) continue;
    await transport.upload(attempt.issueId, image, position);
    attempt.uploadedIds.add(image.id);
    check();
    await progress?.();
  }
  return attempt.issueId;
}
