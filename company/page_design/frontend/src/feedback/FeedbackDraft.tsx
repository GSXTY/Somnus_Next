import { useEffect, useRef, useState, type FormEvent } from 'react';
import { categoryLabels, type Category, type NewIssue } from './feedbackApi';
import { FEEDBACK_RAW_MAX_CHARS, previewFeedbackFile, type ImportedFeedback } from './feedbackImport';
export type DraftFields = Omit<NewIssue, 'client_id'>;
export function validateFeedbackDraft(draft: DraftFields, reviewed: boolean) {
  if (!draft.title.trim() || draft.title.length > 120) return '请填写不超过120字符的问题标题。';
  if (!draft.summary.trim() || draft.summary.length > 1200) return '请填写不超过1200字符的共享摘要。';
  if (!reviewed) return '请先审核共享摘要并确认公开范围。';
  if (draft.source === 'chat_import' && !draft.raw_text.trim()) return '导入原文已清空，请移除本次导入后再提交。';
  if (draft.raw_text.length > FEEDBACK_RAW_MAX_CHARS || new TextEncoder().encode(draft.raw_text).byteLength > 256*1024) return '原文不得超过10万字符或256KB UTF-8。';
  return '';
}
export function FeedbackDraft({ busy, onSubmit }: {busy: boolean; onSubmit(draft: DraftFields): Promise<boolean>}) {
  const [title,setTitle] = useState(''), [summary,setSummary] = useState(''), [raw,setRaw] = useState('');
  const [category,setCategory] = useState<Category>('other'), [product,setProduct] = useState('');
  const [reviewed,setReviewed] = useState(false), [preview,setPreview] = useState<ImportedFeedback>();
  const [sourceName,setSourceName] = useState(''), [error,setError] = useState('');
  const file = useRef<HTMLInputElement>(null); const importGeneration = useRef(0);
  useEffect(() => () => { importGeneration.current++; }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const draft: DraftFields = {title:title.trim(),summary:summary.trim(),category,product:product.trim(),raw_text:raw,source:sourceName?'chat_import':'manual',...(sourceName?{source_name:sourceName}:{})};
    const invalid = validateFeedbackDraft(draft,reviewed); if (invalid) {setError(invalid);return;}
    setError('');
    if (await onSubmit(draft)) { setTitle('');setSummary('');setRaw('');setProduct('');setPreview(undefined);setSourceName('');setReviewed(false); }
  }
  return <form className="sfb-draft" onSubmit={submit} aria-label="提交团队反馈">
    <h2>提交一条问题</h2><p>摘要对所有团队成员共享。原文单独保存在服务器，仅提交人和管理员可查看。</p>
    {error&&<p className="sfb-error" role="alert">{error}</p>}
    <label>问题标题<input value={title} maxLength={120} required disabled={busy} onChange={e=>{setTitle(e.target.value);setReviewed(false);}}/></label>
    <div className="sfb-form-row"><label>分类<select value={category} disabled={busy} onChange={e=>{setCategory(e.target.value as Category);setReviewed(false);}}>{Object.entries(categoryLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <label>产品（可选）<input value={product} maxLength={80} disabled={busy} onChange={e=>{setProduct(e.target.value);setReviewed(false);}}/></label></div>
    <p className="sfb-note">“自动”仅按公开标题、摘要和产品中的关键词分类，不读取原文，不代表AI理解。</p>
    <label>共享摘要<textarea value={summary} maxLength={1200} rows={5} required disabled={busy} placeholder="写清问题、影响和希望得到的支持；请删除客户姓名、联系方式和完整聊天。" onChange={e=>{setSummary(e.target.value);setReviewed(false);}}/></label>
    <section className="sfb-private"><h3>私密原文（可选）</h3><p>可粘贴聊天记录或导入文本。原文不会自动复制为共享摘要；导入后可编辑，提交的是当前内容。</p>
      <button type="button" disabled={busy} onClick={()=>file.current?.click()}>导入文本并预览</button><span className="sfb-note"> TXT / CSV / JSON · UTF-8 · 最大256KB</span>
      <input ref={file} type="file" hidden accept=".txt,.csv,.json" aria-label="选择反馈文本文件" onChange={async e=>{const selected=e.target.files?.[0];e.target.value='';if(!selected||busy)return;const generation=++importGeneration.current;setPreview(undefined);try{const imported=await previewFeedbackFile(selected);if(generation===importGeneration.current){setPreview(imported);setError('');}}catch(failure){if(generation===importGeneration.current)setError(failure instanceof Error?failure.message:'文件读取失败。');}}}/>
      {preview&&<section className="sfb-import-preview" aria-label="本机导入预览"><strong>{preview.name} · {preview.bytes} 字节</strong><p>此内容仅在本机预览，尚未上传。</p><pre>{preview.text}</pre>
        <button type="button" disabled={busy} onClick={()=>{setRaw(preview.text);setSourceName(preview.name);setReviewed(false);setPreview(undefined);}}>使用预览内容作为原文</button>
        <button type="button" disabled={busy} onClick={()=>setPreview(undefined)}>取消导入</button></section>}
      <label>原文<textarea rows={7} value={raw} maxLength={FEEDBACK_RAW_MAX_CHARS} disabled={busy} onChange={e=>{setRaw(e.target.value);setReviewed(false);}}/></label>
      {sourceName&&<div><p className="sfb-note">导入来源：{sourceName}（仅原文授权者可查看）</p><button type="button" disabled={busy} onClick={()=>{importGeneration.current++;setSourceName('');setRaw('');setPreview(undefined);setReviewed(false);}}>移除本次导入</button></div>}
    </section>
    <label className="sfb-review"><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/>我已审核标题、产品和共享摘要，确认可向全体团队成员公开；其中不含客户姓名、联系方式或完整聊天等敏感内容。</label>
    <button type="submit" className="sfb-primary" disabled={busy||!reviewed}>{busy?'正在提交…':'确认提交到团队服务器'}</button>
  </form>;
}
