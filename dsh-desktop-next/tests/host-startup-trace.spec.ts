import { describe, expect, it } from 'vitest'
import { createHostStartupTrace } from '../src/host/startup-trace.ts'
describe('Host startup trace', () => {
  it('separates resolution from boot and diagnoses a blocked pre-plugin loop without leaking configuration', () => {
    let now=0, tick=()=>{}, cleared=0; const records: {event:string;fields:Record<string,unknown>}[]=[];
    const trace=createHostStartupTrace((event,fields)=>records.push({event,fields}),{now:()=>now,cpu:()=>({user:now*1000,system:0}),interval:((callback:()=>void)=>{tick=callback;return {unref(){}}}) as any,clear:()=>{cleared++}});
    now=200;trace.enter('profile-resolution');now=1200;tick();now=81200;tick();trace.enter('boot');now=84200;trace.finish(true);trace.finish(false);tick();
    expect(records.find(x=>x.event==='startup.wait')?.fields).toMatchObject({phase:'profile-resolution',maxDelayMs:79000,phaseMs:81000});
    expect(records.at(-1)?.fields).toMatchObject({phase:'boot',ok:true,elapsedMs:84200});expect(cleared).toBe(1);
    expect(JSON.stringify(records)).not.toContain('token');
  });
  it('keeps failure evidence bounded and tolerates a failed logging sink', () => {
    let cleared=0;const trace=createHostStartupTrace(()=>{throw Error('sink')},{interval:(()=>({unref(){}})) as any,clear:()=>{cleared++}});
    expect(()=>{trace.finish(false);trace.enter('late')}).not.toThrow();expect(cleared).toBe(1);
  });
});
