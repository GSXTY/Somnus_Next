import { it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess, spawn } from 'node:child_process'
import { startProductBackend } from '../src/somnus-backend.ts'
const homes:string[]=[]
afterEach(()=>{vi.useRealTimers();for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true})})
function fixture(){
 vi.useFakeTimers();const home=mkdtempSync(join(tmpdir(),'somnus-supervisor-'));homes.push(home)
 const children:Array<EventEmitter & { exitCode:number|null,signalCode:string|null,stdin:{end:ReturnType<typeof vi.fn>,on:ReturnType<typeof vi.fn>},kill:ReturnType<typeof vi.fn> }>=[]
 const reports:string[]=[];const tokens:unknown[]=[]
 const fakeSpawn=vi.fn((_exe:unknown,_args:unknown,options:any)=>{const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdin:{end:vi.fn(),on:vi.fn()},kill:vi.fn(()=>true)});children.push(child);tokens.push(options.env.SOMNUS_NATIVE_TOKEN);return child as unknown as ChildProcess})
 const backend=startProductBackend({home,packageRoot:home,packaged:false,resourcesPath:home,logFile:join(home,'backend.log'),report:m=>reports.push(m)},{spawn:fakeSpawn as unknown as typeof spawn,restartDelayMs:10,stopGraceMs:10})
 return{backend,children,reports,tokens,home,fakeSpawn}
}
it('caps crash retries in one supervisor and preserves its native capability across restart',async()=>{const f=fixture();for(let i=0;i<4;i++){f.children.at(-1)!.emit('exit',1,null);await vi.advanceTimersByTimeAsync(10)}expect(f.fakeSpawn).toHaveBeenCalledTimes(4);expect(new Set(f.tokens).size).toBe(1);expect(f.reports.at(-1)).toContain('limit');await f.backend.stop()})
it('spawn error without exit retries once and stop during retry delay prevents respawn',async()=>{const f=fixture();f.children[0]!.emit('error',new Error('fixture'));f.children[0]!.emit('exit',1,null);expect(f.reports.filter(m=>m.includes('failed'))).toHaveLength(1);await f.backend.stop();await vi.advanceTimersByTimeAsync(100);expect(f.fakeSpawn).toHaveBeenCalledTimes(1)})
it('concurrent stop shares one completion and signal exit completes immediately',async()=>{const f=fixture();const first=f.backend.stop(),second=f.backend.stop();expect(first).toBe(second);f.children[0]!.signalCode='SIGTERM';f.children[0]!.emit('exit',null,'SIGTERM');await first;expect(f.children[0]!.kill).not.toHaveBeenCalled();expect(f.children[0]!.stdin.end).toHaveBeenCalledTimes(1)})
it('forced shutdown awaits actual exit and rejects refusal instead of claiming clean',async()=>{const f=fixture();f.children[0]!.kill.mockImplementation(()=>{f.children[0]!.emit('exit',null,'SIGKILL');return true});const stopped=f.backend.stop();await vi.advanceTimersByTimeAsync(10);await stopped;expect(f.children[0]!.kill).toHaveBeenCalledWith('SIGKILL');const g=fixture();g.children[0]!.kill.mockReturnValue(false);const rejected=expect(g.backend.stop()).rejects.toThrow('refused');await vi.advanceTimersByTimeAsync(10);await rejected})
it('successful kill without an exit notification remains a shutdown failure',async()=>{const f=fixture();const rejected=expect(f.backend.stop()).rejects.toThrow('did not exit');await vi.advanceTimersByTimeAsync(1010);await rejected})
