import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { attachmentIntakePath } from '../src/attachment-intake.ts'

it('real CSV and XLSX Files choose upload without requesting a native path', () => {
  const native=vi.fn(()=>String.raw`C:\outside\file.xlsx`)
  for(const name of ['data.csv','report.xlsx','REPORT.XLSX'])expect(attachmentIntakePath(new File(['bytes'],name),native)).toBe('')
  expect(native).not.toHaveBeenCalled()
  const text=new File(['text'],'notes.txt')
  expect(attachmentIntakePath(text,native)).toBe(String.raw`C:\outside\file.xlsx`)
  expect(native).toHaveBeenCalledOnce()
})

function officialIntake() {
  const filename=new URL('../../deepseek-harness/packages/client/ui-conversation/src/client/apply.ts',import.meta.url)
  const source=ts.createSourceFile(filename.pathname,readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
  const arrows:string[]=[]
  function visit(node:ts.Node){if(ts.isPropertyAssignment(node)&&node.name.getText(source)==='addFiles'&&ts.isArrowFunction(node.initializer))arrows.push(node.initializer.getText(source));ts.forEachChild(node,visit)}
  visit(source);expect(arrows).toHaveLength(1)
  const code=ts.transpileModule('const intake='+arrows[0],{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText
  const uploaded:File[][]=[],references:any[][]=[],staged:any[]=[]
  const dependencies={sessions:{binding:()=>({session:{getSnapshot:()=>({subagent:null})}})},sessionId:'synthetic-session',t:(key:string)=>key,
    shell:{snapshot:{phase:'editing'},addFiles:(refs:any[],ids:string[])=>{references.push(refs);staged.push(...ids);return true}},
    bridge:{pathFor:(file:File)=>attachmentIntakePath(file,()=>'C:/workspace/'+file.name)},
    isImageMediaType:()=>false,formatFileMention:({path}:{path:string})=>'@'+path,workspaceTitleOf:()=> 'file',
    conversation:{createDrafts:(_id:string,files:File[])=>{uploaded.push(files);return files.map((file,index)=>({id:'draft-'+index,file}))},releaseDraftAttachments:()=>{}},UnsupportedImageMediaTypeError:class extends Error{}}
  const intake=new Function(...Object.keys(dependencies),code+';return intake')(...Object.values(dependencies)) as (files:File[],directories?:Set<File>)=>string|null
  return {intake,uploaded,references,staged}
}

it('actual upstream addFiles stages a selected Excel as a file upload, then its receipt is admissible',async()=>{
  const f=officialIntake(),file=new File(['synthetic-xlsx-bytes'],'selected.xlsx')
  expect(f.intake([file])).toBeNull();expect(f.uploaded[0]).toEqual([file]);expect(f.references[0]).toEqual([]);expect(f.staged).toEqual(['draft-0'])
  const bytes=Buffer.from(await file.arrayBuffer()),ref={attachmentId:'sha256:'+createHash('sha256').update(bytes).digest('hex'),name:file.name,bytes:bytes.length}
  const helper=new URL('../../company/plugins-ui/somnus-backend/feedback-import-host.mjs',import.meta.url).href
  const {admittedExcelAttachments}=await import(helper)
  expect(admittedExcelAttachments({inheritedEventCount:0,snapshotEvents:()=>[{seq:0,type:'user/message',data:{source:{kind:'user'},content:[{type:'file',attachment:ref}]}}]})).toEqual([ref])
})

it('actual upstream addFiles retains other native references and directory handling',()=>{
  const f=officialIntake(),other=new File(['text'],'notes.txt'),directory=new File([],'folder.xlsx')
  expect(f.intake([other,directory],new Set([directory]))).toBeNull()
  expect(f.uploaded[0]).toEqual([]);expect(f.references[0]).toHaveLength(2)
  expect(f.references[0][0].source).toBe('reference');expect(f.references[0][1].appearance).toBe('folder')
})
