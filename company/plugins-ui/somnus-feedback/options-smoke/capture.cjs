const {app,BrowserWindow,protocol}=require('electron'),fs=require('fs'),path=require('path'),assert=require('assert/strict')
const out=process.env.SOMNUS_SMOKE_OUTPUT;app.setPath('userData',path.join(out,'profile-'+Date.now()));app.disableHardwareAcceleration();protocol.registerSchemesAsPrivileged([{scheme:'somnus-test',privileges:{standard:true,secure:true,supportFetchAPI:true}}])
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function csvRows(text){const rows=[],row=[];let cell='',quoted=false;for(let i=1;i<text.length;i++){const ch=text[i];if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else quoted=!quoted}else if(ch===','&&!quoted){row.push(cell);cell=''}else if(ch==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push([...row]);row.length=0;cell=''}else cell+=ch}row.push(cell);rows.push(row);return rows}
app.whenReady().then(async()=>{
 protocol.handle('somnus-test',request=>{const file=new URL(request.url).pathname==='/renderer.js'?'renderer.js':'index.html';return new Response(fs.readFileSync(path.join(out,file)),{headers:{'content-type':file.endsWith('.js')?'application/javascript':'text/html'}})})
 const w=new BrowserWindow({show:false,width:1280,height:950,useContentSize:true,webPreferences:{offscreen:true,backgroundThrottling:false}})
 w.webContents.on('console-message',(_event,_level,message)=>console.log('[renderer]',message))
 const js=code=>w.webContents.executeJavaScript(code).catch(error=>{throw Error(code+' :: '+error.message)}),checks=[]
 const wait=async code=>{for(let i=0;i<100;i++){if(await js(code))return;await delay(40)}throw Error('Timed out '+code+' '+await js('document.body.innerText.slice(-1800)'))}
 const click=selector=>js(`document.querySelector(${JSON.stringify(selector)}).click()`)
 await w.loadURL('somnus-test://app/index.html');
 await wait("document.querySelector('.fb-options-notice')?.textContent.includes('未能读取')");
 await js(`changeValue('textarea[maxlength="100000"]','synthetic retained description')`);
 assert.equal(await js("document.querySelector('.fb-drawer-foot .primary').disabled"),true);checks.push('metadata failure explicitly blocks new submission');
 await js("fixture.fail=false");await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='重新读取选项').click()");
 await wait("document.querySelector('select[aria-label=问题类型]').options.length===2");
 assert.equal(await js("document.querySelector('select[aria-label=产品型号]').disabled"),true);checks.push('optional empty dictionaries remain empty, no fabricated choices');
 assert.equal(await js("document.querySelector('.fb-drawer-foot .primary').disabled"),true);await js("changeValue('select[aria-label=问题类型]','软件问题')");await wait("!document.querySelector('.fb-drawer-foot .primary').disabled");checks.push('description retained; only required issue type blocks new submit, optional blanks allowed');
 await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='配置常用选项').click()");await wait("document.querySelector('[aria-label=常用选项设置]')");
 await js("changeValue('[aria-label=常用选项设置] textarea','Actual entered model')");
 await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='保存选项').click()");await wait("!document.querySelector('[aria-label=常用选项设置]')&&document.querySelector('select[aria-label=产品型号]').options.length===2");
 assert.equal(await js(`document.querySelector('textarea[maxlength="100000"]').value`),'synthetic retained description');assert.equal(await js('fixture.saves'),1);checks.push('admin actual input saves and populates existing form');
 await w.webContents.capturePage().then(image=>fs.writeFileSync(path.join(out,'feedback-options.png'),image.toPNG()));
 await js("fixture.hold=true;reloadOptions()");await wait('fixture.pending.length===1');await js("switchActor()");await wait('fixture.pending.length===2');await js("fixture.pending[0]()");await delay(80);
 assert.equal(await js("document.querySelector('select[aria-label=产品型号]').options.length"),1);checks.push('late account A metadata cannot populate account B form');
 await js('fixture.pending[1]()');await wait("document.querySelector('select[aria-label=产品型号]').options.length===2");assert.equal(await js('fixture.posts'),0);
 fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify({checks,posts:0},null,2));console.log(JSON.stringify({checks,out}));w.destroy();app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
