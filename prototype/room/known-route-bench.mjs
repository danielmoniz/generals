// Local reproducible comparison of predicted route compute vs authoritative
// warm WebSocket ACK. No hosted access or credentials.
import {Miniflare} from 'miniflare';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import RoutePlanner from '../../public/src/route_planner.js';
const current=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
if(!process.argv[2])throw Error('Usage: node prototype/room/known-route-bench.mjs /path/to/baseline-checkout');
const baseline=resolve(process.argv[2]);
const stat=xs=>{let v=[...xs].sort((a,b)=>a-b);return {n:v.length,p50:+v[Math.ceil(v.length*.5)-1].toFixed(2),p95:+v[Math.ceil(v.length*.95)-1].toFixed(2),max:+v.at(-1).toFixed(2)}};
async function client(root,size,seed){
  const persist=await mkdtemp(join(tmpdir(),'generals-route-bench-')),tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
  const mf=new Miniflare({modules:true,modulesRoot:root,scriptPath:join(root,'prototype/room/generals-worker.mjs'),
    compatibilityDate:'2026-01-01',durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},durableObjectsPersist:persist,
    bindings:{GENERALS_ROOMS:JSON.stringify({local:{tokens,seed,options:{map_size:size,fire:false,fog_of_war:true}}}),GENERALS_MAX_MAP_SIZE:'small'}});
  const response=await mf.dispatchFetch('http://localhost/room/local',{headers:{Authorization:'Bearer '+tokens[0],Upgrade:'websocket'}});
  assert.equal(response.status,101);
  const ws=response.webSocket,queue=[],wait=[];
  ws.addEventListener('message',e=>{const msg=JSON.parse(e.data);if(wait.length)wait.shift()(msg);else queue.push(msg)});
  ws.accept();const receive=()=>queue.length?Promise.resolve(queue.shift()):new Promise(resolve=>wait.push(resolve));
  let frame=await receive();
  return {get frame(){return frame},async act(command){
    const s=performance.now();ws.send(JSON.stringify({seq:frame.seq,command}));const result=await receive();
    assert.equal(result.type,'state',JSON.stringify(result));assert.equal(result.seq,frame.seq+1);
    const latency=performance.now()-s;frame=result;return latency;
  },async close(){ws.close();await mf.dispose();await rm(persist,{recursive:true,force:true})}};
}
for(const size of ['tiny','small']){
  const samples={baseline:[],candidate:[],preview:[]},frames={baseline:[],candidate:[]};
  for(const seed of [42,7,2026]){
    const old=await client(baseline,size,seed),next=await client(current,size,seed);
    try{
      let candidates;
      const initial=next.frame.view,u=initial.own[0],id=u.id;
      candidates=initial.terrain.flatMap((row,x)=>row.map((t,y)=>({x,y,t})))
        .filter(p=>p.t.passable&&Math.abs(p.x-u.at.x)+Math.abs(p.y-u.at.y)>4)
        .sort((a,b)=>b.x-a.x||a.y-b.y).slice(0,30)
        .map(({x,y})=>({kind:'planMove',unitId:id,target:{x,y}}))
        .filter(c=>RoutePlanner.preview(initial.planning,u,c)).slice(0,9);
      assert(candidates.length>=4);
      for(let i=0;i<candidates.length;i++){
        const command=candidates[i],view=next.frame.view,unit=view.own.find(u=>u.id===id);
        const start=performance.now(),predicted=RoutePlanner.preview(view.planning,unit,command),compute=performance.now()-start;
        assert(predicted);
        let a,b;
        if(i%2){b=await next.act(command);a=await old.act(command)}
        else {a=await old.act(command);b=await next.act(command)}
        const after=next.frame.view.own.find(u=>u.id===id),oldAfter=old.frame.view.own.find(u=>u.id===id);
        assert.deepEqual(after.plannedPath,predicted.plannedPath);
        assert.deepEqual(after.plannedTurns,predicted.plannedTurns);
        assert.deepEqual(after.plannedPath,oldAfter.plannedPath);
        if(i>0){samples.baseline.push(a);samples.candidate.push(b);samples.preview.push(compute);
          frames.baseline.push(Buffer.byteLength(JSON.stringify(old.frame)));frames.candidate.push(Buffer.byteLength(JSON.stringify(next.frame)));}
      }
    }finally{await old.close();await next.close();}
  }
  console.log(JSON.stringify({size,measurement:'Local warm WebSocket ACK and pure preview CPU ms; no WAN or UI timing',
    baseline:stat(samples.baseline),candidate:stat(samples.candidate),preview:stat(samples.preview),
    maximumFrameBytes:Object.fromEntries(Object.entries(frames).map(([k,v])=>[k,Math.max(...v)]))}));
}
