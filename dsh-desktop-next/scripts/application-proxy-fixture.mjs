import { app, session } from 'electron'
import { createServer } from 'node:http'
import { configureApplicationProxy } from '../src/application-proxy.ts'
const servers=[]
const listen=async handler=>{const server=createServer(handler);servers.push(server);await new Promise(r=>server.listen(0,'127.0.0.1',r));return server.address().port}
let proxyHits=0,targetHits=0
let timer=setTimeout(()=>{console.error('fixture timeout');app.exit(1)},15000)
async function run() { try {
 await app.whenReady();console.log('app-ready')
 const resets={headers:0,body:0};const target=await listen((q,r)=>{ if(q.url==='/reset-headers'){resets.headers++;q.socket.destroy();return} if(q.url==='/reset-body'){resets.body++;r.writeHead(200,{'content-length':'100'});r.write('partial');setTimeout(()=>r.destroy(),10);return} targetHits++;r.end('target')})
 const proxy=await listen((_q,r)=>{proxyHits++;r.end('proxy')})
 const owned=session.fromPartition('somnus-owned-proxy-fixture')
 const untouched=session.fromPartition('somnus-guest-proxy-fixture')
 await owned.setProxy({mode:'fixed_servers',proxyRules:`http=127.0.0.1:${proxy}`,proxyBypassRules:'<-loopback>'})
 await untouched.setProxy({mode:'fixed_servers',proxyRules:`http=127.0.0.1:${proxy}`,proxyBypassRules:'<-loopback>'})
 console.log('sessions-configured');const url=`http://127.0.0.1:${target}/fixture`
 if(await(await owned.fetch(url)).text()!=='proxy')throw Error('proxy fixture not active')
 console.log('first-proxied');await configureApplicationProxy(owned,false);console.log('direct-configured')
 if(await(await owned.fetch(url)).text()!=='target')throw Error('owned session not direct')
 console.log('direct-fetched');if(await(await untouched.fetch(url)).text()!=='proxy')throw Error('guest session changed')
 if(proxyHits!==2||targetHits!==1)throw Error('unexpected request count')
 for(const phase of ['headers','body']){let failed=false;try{const resetPort=await listen((q,r)=>{resets[phase]++;if(phase==='headers'){q.socket.destroy();return}r.writeHead(200,{'content-length':'100'});r.write('partial');setTimeout(()=>r.destroy(),10)});const response=await owned.fetch('http://127.0.0.1:'+resetPort+'/reset-'+phase,{method:'POST',body:'synthetic',signal:AbortSignal.timeout(3000)});await response.text()}catch{failed=true}if(!failed||resets[phase]!==1)throw Error('reset was not bounded or POST repeated: '+phase+' failed='+failed+' count='+resets[phase])}
 console.log(JSON.stringify({proxyHits,targetHits,ownedDirect:true,guestUnchanged:true,resets}))
 clearTimeout(timer)
 await Promise.all(servers.map(s=>new Promise(r=>{s.closeAllConnections();s.close(r)})))
 app.exit(0)
}catch(error){console.error(error.message);clearTimeout(timer);for(const s of servers)s.close();app.exit(1)}

}
void run()
