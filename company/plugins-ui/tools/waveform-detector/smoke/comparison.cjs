const {app,BrowserWindow,protocol}=require('electron'),fs=require('fs'),path=require('path'),assert=require('node:assert/strict')
const out=process.env.SOMNUS_WAVEFORM_OUTPUT;app.setPath('userData',fs.mkdtempSync(path.join(out,'comparison-profile-')));app.disableHardwareAcceleration();protocol.registerSchemesAsPrivileged([{scheme:'somnus-compare',privileges:{standard:true,secure:true,supportFetchAPI:true}}])
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),checks=[]
app.whenReady().then(async()=>{
 protocol.handle('somnus-compare',request=>{const name=new URL(request.url).pathname.slice(1);if(!/^(index|renderer)-(old|new)\.(html|js|css)$/.test(name))return new Response('',{status:404});return new Response(fs.readFileSync(path.join(out,name)),{headers:{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'}})})
 const win=new BrowserWindow({show:false,width:1573,height:950,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}})
 win.webContents.session.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith('somnus-compare:')&&!details.url.startsWith('blob:')}))
 const js=code=>win.webContents.executeJavaScript(code),wait=async code=>{for(let i=0;i<100;i++){if(await js(code))return;await delay(30)}throw Error('Condition timeout: '+code)}
 for(const kind of ['old','new']){
  console.log('[comparison] '+kind);await win.loadURL('somnus-compare://fixture/index-'+kind+'.html');await wait('typeof renderFixture==="function"');await js('renderFixture("results")');await wait('!!document.querySelector("canvas")&&!!document.querySelector(".wfd-decision-evidence")')
  for(const [width,height] of [[1573,950],[1573,900],[1573,760],[640,900]]){
   win.setContentSize(width,height);await delay(220);await js('document.querySelector(".wfd").scrollTop=0')
   const metrics=await js(`(()=>{const root=document.querySelector('.wfd'),panels=document.querySelector('.wfd-panels'),rootBox=root.getBoundingClientRect(),plot=panels.getBoundingClientRect();const box=selector=>{const r=document.querySelector(selector)?.getBoundingClientRect();return r?{top:r.top,height:r.height,bottom:r.bottom}:null};return{rootHeight:rootBox.height,rootWidth:rootBox.width,scrollWidth:root.scrollWidth,head:box('.wfd-head'),tasks:box('.wfd-session-tasks'),status:box('.wfd-status'),toolbar:box('.wfd-toolbar'),channels:box('.wfd-channel-picker'),overview:box('.wfd-overview'),wave:box('.wfd-panels'),visibleWaveHeight:Math.max(0,Math.min(plot.bottom,innerHeight)-Math.max(plot.top,0)),waveFraction:Math.max(0,Math.min(plot.bottom,innerHeight)-Math.max(plot.top,0))/innerHeight,canvasHeights:[...document.querySelectorAll('canvas')].map(c=>c.getBoundingClientRect().height),pressureLegends:[...document.querySelectorAll('.wfd-panel-card')][0]?.querySelectorAll('.wfd-legend-chip').length,title:document.querySelector('.wfd-head p')?.textContent}})()`)
   assert.match(metrics.title,/13 个通道/);assert.ok(metrics.canvasHeights.includes(420),'pressure group must retain its 420px canvas');assert.ok(metrics.rootWidth+2>=metrics.scrollWidth)
   const file=kind+'-'+width+'x'+height;checks.push({kind,width,height,...metrics});await delay(100);fs.writeFileSync(path.join(out,file+'.png'),(await win.webContents.capturePage()).toPNG());fs.writeFileSync(path.join(out,'layout-comparison.json'),JSON.stringify({checks,realDetectorStarted:false},null,2))
  }
  assert.equal((await js('fixtureRequests()')).filter(r=>r.method==='POST').length,0)
 }
 for(const current of checks.filter(c=>c.kind==='new')){const original=checks.find(c=>c.kind==='old'&&c.width===current.width&&c.height===current.height);for(const section of ['head','tasks','status','toolbar','channels','overview','wave'])assert.ok(Math.abs(current[section].height-original[section].height)<2,section+' layout must match the original')}
 console.log('[comparison] PASS identical section heights at four viewports');win.destroy();app.quit()
}).catch(error=>{console.error(error);app.exit(1)})
