import { createServer } from 'node:http'
import { mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { it,expect } from 'vitest'
import { prepareSomnusDataTools } from '../src/somnus-host-adapter.ts'
it('publishes a private live capability without duplicate MCP probes or Profile edits and revokes only its own lease',async()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-live-contract-'))
 const lease={id:'c'.repeat(32),data_servers:[{id:'database',token:'d'.repeat(64)}],detection:{version:1,token:'e'.repeat(64)}}
 const paths:string[]=[]
 const server=createServer((request,response)=>{paths.push(request.url??'');response.setHeader('content-type','application/json');response.end(JSON.stringify(request.method==='DELETE'?{revoked:true}:request.url==='/api/health'?{ok:true}:lease))})
 server.listen(0,'127.0.0.1');await once(server,'listening')
 try{
  const address=server.address();if(!address||typeof address==='string')throw Error('fixture address')
  writeFileSync(join(home,'somnus-backend.json'),JSON.stringify({port:address.port}));writeFileSync(join(home,'somnus-native-token'),'f'.repeat(64))
  const patchFile=join(home,'cordis.patch.yml');writeFileSync(patchFile,'# user patch\n[]\n')
  const liveFile=join(home,'somnus-runtime-tools.json')
  const binding=await prepareSomnusDataTools({home,patchFile,liveFile,accountKey:`${'a'.repeat(32)}:1:${'b'.repeat(64)}`,log:()=>{}})
  expect(binding.servers).toBe(2);expect(readFileSync(patchFile,'utf8')).toBe('# user patch\n[]\n')
  expect(paths.filter(path=>path.includes('/mcp/'))).toHaveLength(0)
  expect(JSON.parse(readFileSync(liveFile,'utf8')).lease.id).toBe(lease.id)
  const newer={lease:{id:'a'.repeat(32)}};writeFileSync(liveFile,JSON.stringify(newer));await binding.dispose()
  expect(JSON.parse(readFileSync(liveFile,'utf8'))).toEqual(newer)
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(home,{recursive:true,force:true})}
})
