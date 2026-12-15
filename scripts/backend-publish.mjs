/** Replace only our frozen backend directory; retain a recoverable previous build. */
import { cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
function noLink(path) { if(existsSync(path)&&lstatSync(path).isSymbolicLink())throw new Error('Backend publish refuses linked directories') }
export function publishBackend({backendDir,produced,storageRoot,rename=renameSync,copy=cpSync}) {
  const dist=resolve(backendDir,'dist'),target=join(dist,'SomnusBackend')
  noLink(backendDir);noLink(dist);noLink(target);noLink(produced)
  mkdirSync(dist,{recursive:true})
  const id=randomUUID(),candidate=join(dist,'.SomnusBackend.next-'+id)
  const backup=resolve(storageRoot,'backend','backups','SomnusBackend-'+id)
  if(dirname(candidate)!==dist||dirname(target)!==dist)throw new Error('Invalid managed backend publish path')
  mkdirSync(dirname(backup),{recursive:true});noLink(dirname(backup))
  let moved=false
  try {
    copy(produced,candidate,{recursive:true,errorOnExist:true,force:false})
    if(existsSync(target)){rename(target,backup);moved=true}
    try { rename(candidate,target) }
    catch(error) { if(moved&&!existsSync(target))rename(backup,target);throw error }
  } finally {
    // This is a generated, UUID-named candidate verified beneath our dist, never dist itself.
    if(existsSync(candidate))rmSync(candidate,{recursive:true,force:true})
  }
  return {target,backup:moved?backup:undefined}
}
