export const FEEDBACK_IMPORT_MAX_BYTES = 256 * 1024;
export const FEEDBACK_RAW_MAX_CHARS = 100_000;
export type ImportedFeedback = { name: string; text: string; bytes: number };
/** Local preview only. This module does not import a transport or write browser storage. */
export async function previewFeedbackFile(file: File): Promise<ImportedFeedback> {
  if (!/\.(txt|csv|json)$/i.test(file.name)) throw new Error('仅支持 .txt、.csv、.json 文本文件。');
  if (file.size <= 0 || file.size > FEEDBACK_IMPORT_MAX_BYTES) throw new Error('文件须非空且不超过256KB。');
  if ((file.name.split(/[\\/]/).pop() || '').length > 128) throw new Error('文件名不得超过128字符，请重命名后重试。');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > FEEDBACK_IMPORT_MAX_BYTES) throw new Error('文件超过256KB。');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('文件不是有效 UTF-8 文本，请先转换编码。'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new Error('检测到二进制或控制字符，请选择纯文本文件。');
  if (!text.trim() || text.length > FEEDBACK_RAW_MAX_CHARS) throw new Error('原文须非空且不超过10万字符。');
  if (/\.json$/i.test(file.name)) {
    try { JSON.parse(text); } catch { throw new Error('JSON 文件格式无效，请检查后重新导入。'); }
  }
  return { name: file.name.split(/[\\/]/).pop() || 'feedback.txt', text, bytes: bytes.byteLength };
}
