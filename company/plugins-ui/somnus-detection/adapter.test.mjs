import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {leaseRows,prepareSomnusDataTools} from '../../../dsh-desktop-next/src/somnus-host-adapter.ts';

test('detection capability remains outside YAML and invalid tokens are rejected',()=>{
 const token='b'.repeat(64), id='a'.repeat(32);
 const built=leaseRows({id,data_servers:[{id:'database',token:'c'.repeat(64)}],detection:{version:1,token}},'http://127.0.0.1:1234');
 assert.match(built.rows.join('\n'),/@local\/somnus-detection/);
 assert.ok(!built.rows.join('\n').includes(token));
 assert.equal(built.env.get('DSH_SOMNUS_DETECTION_ENDPOINT'),`http://127.0.0.1:1234/api/assistant/dsh-next-runtime/${id}/detection`);
 assert.throws(()=>leaseRows({id,detection:{version:1,token:'bad'}},'http://127.0.0.1:1234'));
});

test('dispose revokes once and preserves user profile rows and replacement environment',async t=>{
 const home=await mkdtemp(join(tmpdir(),'somnus-adapter-test-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const patchFile=join(home,'cordis.patch.yml'), id='a'.repeat(32);
 await writeFile(join(home,'somnus-backend.json'),JSON.stringify({port:1234}));
 await writeFile(join(home,'somnus-native-token'),'d'.repeat(64));
 await writeFile(patchFile,'- id: user-plugin\n  disabled: false\n');
 const previous=globalThis.fetch, deletes=[];t.after(()=>{globalThis.fetch=previous});
 globalThis.fetch=async(url,options={})=>{
   if(options.method==='DELETE'){deletes.push(url);return Response.json({revoked:true})}
   if(url.endsWith('/api/health'))return Response.json({ok:true});
   if(url.endsWith('/dsh-next-runtime'))return Response.json({id,data_servers:[{id:'database',token:'b'.repeat(64)}],detection:{version:1,token:'c'.repeat(64)}});
   return Response.json({result:{tools:[]}});
 };
 const result=await prepareSomnusDataTools({home,patchFile,log:()=>{}});
 assert.equal(result.leaseId,id);assert.equal(result.servers,1);
 assert.match(await readFile(patchFile,'utf8'),/@local\/somnus-detection/);
 process.env.DSH_SOMNUS_DETECTION_TOKEN='new-generation';
 await result.dispose();await result.dispose();
 assert.equal(deletes.length,1);assert.equal(process.env.DSH_SOMNUS_DETECTION_TOKEN,'new-generation');
 delete process.env.DSH_SOMNUS_DETECTION_TOKEN;
 const after=await readFile(patchFile,'utf8');assert.match(after,/user-plugin/);assert.ok(!after.includes(id));
});
