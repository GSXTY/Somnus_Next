import test from 'node:test'
import assert from 'node:assert/strict'
import { patchSomnusBoot } from './somnus-boot-patch.mjs'
const source = 'await globalThis.__DSH_BOOT_READY__?.promise;const t=globalThis;qt.failed(e instanceof Error?e.message:String(e)).catch(console.error);this.page=new Qk(e)}async run(e);await ew(a,this.container)}catch(t){console.error(t),'
test('product boot patch is idempotent and installs one persistent surface/error bridge', () => {
  const once = patchSomnusBoot(source)
  assert.equal(patchSomnusBoot(once), once)
  assert.equal(once.split('/*somnus-startup-surface:start*/').length - 1, 1)
  assert.match(once, /handled:true/)
  assert.match(once,/phase:"waiting-host"/)
  assert.match(once,/await globalThis.__DSH_BOOT_READY__\?\.promise;globalThis.__SOMNUS_STARTUP_SURFACE__\?\.setBoot\(\{phase:"activating-client"/)
  assert.match(once, /setBoot\(\{phase: "ready"\}/)
})
test('upstream anchor changes and duplicate generated regions fail loudly', () => {
  assert.throws(() => patchSomnusBoot('unrelated upstream'), /anchor/)
  assert.throws(() => patchSomnusBoot(source + source), /expected once/)
  assert.throws(() => patchSomnusBoot('/*somnus-startup-surface:start*/' + source), /generated region/)
  assert.throws(() => patchSomnusBoot(patchSomnusBoot(source) + '/*somnus-startup-surface:start*/'), /generated region/)
})

test('previous installed product patch upgrades to phase-aware timing and remains idempotent',()=>{const fresh=patchSomnusBoot(source);const previous=fresh.replace('phase:"waiting-host",message:"正在等待本地服务…"','phase:"loading",message:"正在启动…"').replace('globalThis.__SOMNUS_STARTUP_SURFACE__?.setBoot({phase:"activating-client",message:"正在加载启动组件…"});','');assert.notEqual(previous,fresh);assert.equal(patchSomnusBoot(previous),fresh);assert.equal(patchSomnusBoot(patchSomnusBoot(previous)),fresh)})
