import { startupSurfaceBootstrap } from '../company/startup-surface.mjs'

export function patchSomnusBoot(source) {
const edit = (anchor,replacement,label) => ({anchor,replacement,label})
function applyEdits(input,edits) { let next=input;for(const {anchor,replacement,label} of edits) {const count=next.split(anchor).length-1;if(count===0&&next.includes(replacement))continue;if(count!==1)throw new Error('Somnus boot anchor '+label+' expected once, found '+count);next=next.replace(anchor,replacement)}return next }
const surfaceInstall = 'globalThis.__somnusSurfaceBootstrap(globalThis).setBoot({phase:"waiting-host",message:"正在等待本地服务…"});'
// Upgrade the one previously shipped constructor patch; unknown anchors still fail loudly.
const previousConstructor = 'this.page=new Qk(e);globalThis.__somnusSurfaceBootstrap(globalThis).setBoot({phase:"loading",message:"正在启动…"});}async run(e)'
if (source.includes(previousConstructor)) {
  if (source.split(previousConstructor).length !== 2) throw new Error('duplicate previous startup constructor')
  source = source.replace(previousConstructor, 'this.page=new Qk(e)}async run(e)')
}
const surfaceStart = '/*somnus-startup-surface:start*/'
const surfaceEnd = '/*somnus-startup-surface:end*/'
const surfaceCode = `${surfaceStart}globalThis.__somnusSurfaceBootstrap=${startupSurfaceBootstrap.toString()};${surfaceEnd}`
function withSurfaceCode(source) {
  const start = source.indexOf(surfaceStart), end = source.indexOf(surfaceEnd)
  if ((start < 0) !== (end < 0) || (start >= 0 && source.indexOf(surfaceStart, start + 1) >= 0)) throw new Error('invalid startup surface generated region')
  return start < 0 ? surfaceCode + '\n' + source : source.slice(0,start) + surfaceCode + source.slice(end + surfaceEnd.length)
}
return applyEdits(withSurfaceCode(source), [
  edit('await globalThis.__DSH_BOOT_READY__?.promise;const t=globalThis', 'await globalThis.__DSH_BOOT_READY__?.promise;globalThis.__SOMNUS_STARTUP_SURFACE__?.setBoot({phase:"activating-client",message:"正在加载启动组件…"});const t=globalThis', 'activation deadline starts after real Host readiness'),
  edit('qt.failed(e instanceof Error?e.message:String(e)).catch(console.error)', 'qt.failed(e instanceof Error?e.message:String(e),globalThis.__SOMNUS_STARTUP_SURFACE__?{handled:true}:void 0).catch(console.error)', 'handled product boot failure'),
  edit('this.page=new Qk(e)}async run(e)', `this.page=new Qk(e);${surfaceInstall}}async run(e)`, 'persistent product startup surface'),
  edit('await ew(a,this.container)}catch(t){console.error(t),', 'await ew(a,this.container);globalThis.__SOMNUS_STARTUP_SURFACE__?.setBoot({phase: "ready"})}catch(t){globalThis.__SOMNUS_STARTUP_SURFACE__?.setBoot({phase: "error",message:t instanceof Error?t.message:String(t),retry:()=>globalThis.location.reload()});console.error(t),', 'boot surface completion and failure'),
])
}
