// Opt-in, synthetic local workerd only. No Cloudflare account, user traces,
// production credentials, or public listener. Run the same harness on
// compact and domain-checkpoint candidates with identical scenario options.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Miniflare} from 'miniflare';
import {createMatch,RULES_HASH} from '../headless/generated.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const domain=process.env.GENERALS_BENCH_DOMAIN==='1';
const eviction=process.env.GENERALS_BENCH_EVICT==='1';
const domainCadence=Number(process.env.GENERALS_BENCH_CADENCE||10);
assert([1,10].includes(domainCadence));
const requestedSizes=(process.env.GENERALS_BENCH_SIZES||'tiny,small').split(',');
const requestedSeeds=(process.env.GENERALS_BENCH_SEEDS||'7,42,314').split(',').map(Number);
const maxEvents=180,frameLimit=262144;
assert(requestedSizes.every(s=>['tiny','small'].includes(s)));
assert(requestedSeeds.every(s=>[7,42,314].includes(s)));
const q=(xs,p)=>xs.length?Math.round(xs.slice().sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1]*10)/10:null;
const stats=xs=>({n:xs.length,p50:q(xs,.5),p95:q(xs,.95),max:q(xs,1)});
const canonical=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const scenario=(size,seed)=>({seed,options:{map_size:size,fire:true,city_based_supply:seed!==42,
  advanced_victory:seed===314,fog_of_war:seed!==314,location:seed===7?'test':'black_forest',
  factions:seed===314?['aztecs','carthage']:['mongols','romans']},tokens:[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')]});
const roomUrl='http://localhost/room/bench';
function runtime(persist,config){
  return new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),
    compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],
    durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify({bench:config}),
      GENERALS_COMPACT_TURNS:'1',GENERALS_DOMAIN_CHECKPOINTS:domain?'1':'0',GENERALS_DOMAIN_CADENCE:String(domainCadence),GENERALS_MAX_MAP_SIZE:'small',
      GENERALS_MAX_FRAME_BYTES:String(frameLimit),GENERALS_MAX_EVENTS:String(maxEvents),
      // Synthetic machine-paced load only, not the hosted per-minute setting.
      GENERALS_ACTIONS_PER_MINUTE:'1000'}});
}
async function connect(mf,token){
  const r=await mf.dispatchFetch(roomUrl,{headers:{Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token}});
  assert.equal(r.status,101);assert.equal(r.headers.get('Sec-WebSocket-Protocol'),'generals.v1');
  const ws=r.webSocket,queue=[],waiters=[];
  ws.addEventListener('message',e=>{
    const data=JSON.parse(e.data),next=waiters.shift();next?next(data):queue.push(data);
  });ws.accept();
  return {ws,send:m=>ws.send(JSON.stringify(m)),receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('local workerd message timeout')),120000);
    waiters.push(m=>{clearTimeout(timer);resolve(m)});
  })};
}
async function files(dir){
  const entries=await readdir(dir,{withFileTypes:true});return (await Promise.all(entries.map(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]))).flat();
}
async function storage(persist,seq,expectedLog){
  // Actual SQLite, read-only, after disposing the entire workerd runtime.
  // Only count bytes and compare this synthetic event log; never print data,
  // fixture tokens or metadata.
  for(const path of await files(persist)){
    if(!path.endsWith('.sqlite'))continue;
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
      if(!tables.has('events'))continue;
      const count=db.prepare('SELECT COUNT(*) AS count FROM events').get().count;
      if(count!==seq)continue;
      const log=db.prepare('SELECT seq,side,command FROM events ORDER BY seq').all().map((r,i)=>{
        assert.equal(r.seq,i+1);return {side:r.side,command:JSON.parse(r.command)};
      });
      assert.deepEqual(log,expectedLog);
      const tableBytes=(name)=>{
        if(!tables.has(name))return null;
        const columns=db.prepare('PRAGMA table_info('+name+')').all().map(r=>r.name);
        if(!columns.includes('record'))return {columns,rows:db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n};
        const result=db.prepare('SELECT COUNT(*) AS rows, COALESCE(SUM(length(CAST(record AS BLOB))),0) AS bytes, COALESCE(MAX(length(CAST(record AS BLOB))),0) AS maxRecordBytes FROM '+name).get();
        return {...result,latestSeq:columns.includes('through_seq')?db.prepare('SELECT MAX(through_seq) AS seq FROM '+name).get().seq:null};
      };
      return {events:count,eventBytes:db.prepare('SELECT COALESCE(SUM(length(CAST(command AS BLOB))),0) AS bytes FROM events').get().bytes,
        compact:tableBytes('turn_checkpoints'),domain:tableBytes('state_checkpoints'),sqliteMainBytes:(await stat(path)).size,sqliteWalBytes:await stat(path+'-wal').then(s=>s.size,()=>0),sqliteShmBytes:await stat(path+'-shm').then(s=>s.size,()=>0)};
    }finally{db.close()}
  }
  throw Error('expected synthetic SQLite database not found');
}

for(const size of requestedSizes)for(const seed of requestedSeeds){
  const cfg=scenario(size,seed), reference=createMatch(seed,cfg.options,{recordTrace:false,compactTurns:true});
  const persist=await mkdtemp(join(tmpdir(),'generals-checkpoint-workerd-'));
  let mf=null,peers=[],frames=[],seq=0,turns=0,frameMax=0,hiddenChecks=0,rejected=0;
  const times={},warmTimes={},ackRows=[],cold=[],sql=[],evictionSamples=[],beforeStart=performance.now();
  let evictedNext=null,afterInvalid=false,lastScheduledCheckpoint=0;
  const trajectory=createHash('sha256');
  const checkpointDigest=()=>trajectory.update(canonical({seq,snapshot:reference.snapshot(),frames})+'\n');
  const sentLog=[];
  function validate(full=false){
    for(let side=0;side<2;side++){
      const frame=frames[side],v=frame.view;
      assert.equal(frame.type,'state');assert.equal(frame.seq,seq);assert.equal(v.side,side);
      assert.deepEqual(Object.keys(frame).sort(),['seq','type','view']);
      assert.deepEqual(v,reference.observe(side,full));
      frameMax=Math.max(frameMax,Buffer.byteLength(JSON.stringify(frame)));assert(frameMax<=frameLimit);
      const hidden=reference.snapshot().units.filter(u=>u.side!==side&&!v.terrain[u.at.x][u.at.y].visible);
      hiddenChecks+=hidden.length;
      assert(hidden.every(u=>!v.enemies.some(e=>e.id===u.id)));
      assert(v.enemies.every(u=>u.side!==side&&Object.keys(u).sort().join(',')==='active,at,battle,id,name,quantity,side,sprite,type'&&v.terrain[u.at.x][u.at.y].visible));
      assert(v.actions.every(a=>a.unitId===undefined||v.own.some(u=>u.id===a.unitId)));
      assert(v.recentBattles.every(b=>b.ownUpdates.every(u=>u.side===side)));
      for(const t of v.terrain.flat())if(!t.visible)for(const k of ['owner','fire','pillaged','ruined','burned','sacked','population','supply'])assert(!Object.hasOwn(t,k),k);
      if(v.turn!==side){assert.deepEqual(v.actions,[]);if(cfg.options.fog_of_war)assert.deepEqual(v.enemies,[]);}
    }
  }
  async function open(label){
    const t=performance.now();mf=runtime(persist,cfg);
    await mf.ready;const ready=performance.now();
    peers=[await connect(mf,cfg.tokens[0])];const first=await peers[0].receive(),firstAt=performance.now();
    peers.push(await connect(mf,cfg.tokens[1]));const second=await peers[1].receive(),secondAt=performance.now();
    frames=[first,second];validate(true);
    cold.push({label,seq,completedTurns:turns,runtimeReadyMs:Math.round(ready-t),firstPrivateFrameMs:Math.round(firstAt-ready),
      secondPrivateFrameMs:Math.round(secondAt-firstAt),totalMs:Math.round(secondAt-t)});
  }
  async function close(inspect=true){
    for(const p of peers)try{p.ws.close()}catch{};peers=[];
    if(mf){await mf.dispose();mf=null;}
    if(inspect)sql.push({seq,...await storage(persist,seq,sentLog)});
  }
  async function coldRestart(label){
    const before=structuredClone(frames);
    await close();await open(label);assert.deepEqual(frames,before);
    // The protected room protocol is still fail-closed after restart.
    const unauthorized=await mf.dispatchFetch(roomUrl);assert.equal(unauthorized.status,401);
    const response=await mf.dispatchFetch(roomUrl,{headers:{Authorization:'Bearer '+cfg.tokens[0]}});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),frames[0]);
  }
  async function act(side,command,duplicate=false){
    if(seq>=maxEvents||frames[side].view.winner!==null)return false;
    const category=evictedNext?'hibernated':afterInvalid?'afterInvalid':'warm';
    const start=performance.now(),message={seq,command};
    peers[side].send(message);if(duplicate)peers[side].send(message);
    const actor=await peers[side].receive();
    if(actor.type==='error'){
      if(evictedNext){evictionSamples.push({...evictedNext,kind:command.kind,response:'error',ackMs:Math.round(performance.now()-start)});evictedNext=null;}
      assert.equal(actor.error,'invalid-action');
      assert.throws(()=>reference.perform(side,command),/invalid-action/);
      rejected++;afterInvalid=true;return false;
    }
    assert.equal(actor.type,'state');
    const other=await peers[1-side].receive(),elapsed=performance.now()-start;
    assert.equal(other.type,'state');
    if(evictedNext){evictionSamples.push({...evictedNext,kind:command.kind,response:'state',ackMs:Math.round(elapsed)});evictedNext=null;}
    if(duplicate){const extra=await peers[side].receive();assert.deepEqual(extra,{type:'error',error:'stale-seq'});rejected++;}
    reference.perform(side,command);sentLog.push({side,command});
    seq++;frames[side]=actor;frames[1-side]=other;validate(seq%19===0);checkpointDigest();
    (times[command.kind]??=[]).push(elapsed);
    if(category==='warm')(warmTimes[command.kind]??=[]).push(elapsed);
    const scheduledCheckpoint=command.kind==='endTurn'&&seq-lastScheduledCheckpoint>=domainCadence;
    if(scheduledCheckpoint)lastScheduledCheckpoint=seq;
    ackRows.push({seq,kind:command.kind,category,scheduledCheckpoint,ms:Math.round(elapsed*10)/10});
    afterInvalid=false;
    if(command.kind==='endTurn')turns++;
    if([60,120,180].includes(seq))await coldRestart('action-'+seq);
    if(eviction&&[30,90,150].includes(seq)&&frames[0].view.winner===null){
      // Miniflare's pinned local dev-control API genuinely evicts this DO
      // while hibernating rather than closing its existing private WebSockets.
      // The next command measures reconstruction + decision + persistence + ACK.
      const t=performance.now();
      await mf.unsafeEvictDurableObject('', 'GeneralsRoom',{name:'bench',webSockets:'hibernate'});
      evictedNext={seq,evictControlMs:Math.round(performance.now()-t)};
    }
    return true;
  }
  try{
    await open('initial');checkpointDigest();
    let queuedDuplicateProved=false;
    while(seq<maxEvents&&turns<55&&frames[0].view.winner===null){
      const side=frames[0].view.turn, turn=turns, units=frames[side].view.own.map(u=>u.id);
      for(const id of units){
        const v=frames[side].view,u=v.own.find(a=>a.id===id);if(!u||seq>=maxEvents||v.winner!==null)break;
        if((turn+seed)%3===0){
          const action=v.actions.find(a=>a.kind==='unitAction'&&a.unitId===id&&['start_fire','capture','sack','pillage'].includes(a.action));
          if(action)await act(side,action);
        }
        const own=frames[side].view.own.find(a=>a.id===id);if(!own)continue;
        const v2=frames[side].view,goals=v2.enemies.filter(e=>e.id).map(e=>e.at);
        const goal=goals.length&&seed!==7?goals[0]:{x:Math.floor(v2.size.width/2)+(side===0?2:-2),y:Math.floor(v2.size.height/2)};
        const dist=p=>Math.abs(p.x-goal.x)+Math.abs(p.y-goal.y);
        const moves=v2.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>dist(a.target)-dist(b.target)||a.target.x-b.target.x||a.target.y-b.target.y);
        if(moves.length&&own.canPlan&&(turn+seed)%4===0){
          if(await act(side,{kind:'planMove',unitId:id,target:moves[0].target})){
            const now=frames[side].view.own.find(a=>a.id===id);
            if(now?.canQueue&&moves.length>1)await act(side,{kind:'queueMove',unitId:id,target:moves[1].target});
          }
        }else if(moves.length){
          const duplicate=!queuedDuplicateProved&&seq>0;
          if(await act(side,moves[0],duplicate)&&duplicate)queuedDuplicateProved=true;
        }
      }
      if(seq<maxEvents&&frames[side].view.winner===null)await act(side,{kind:'endTurn'});
    }
    assert(queuedDuplicateProved);
    await coldRestart('final-a');await coldRestart('final-b');await close();
    console.log(JSON.stringify({RULES_HASH,domain,eviction,domainCadence,size,seed,seq,turns,winner:frames[0].view.winner,frameMax,hiddenChecks,rejected,trajectorySHA256:trajectory.digest('hex'),eventSHA256:createHash('sha256').update(canonical(sentLog)).digest('hex'),
      commandAckMs:Object.fromEntries(Object.entries(times).map(([kind,xs])=>[kind,stats(xs)])),allCommandAckMs:stats(Object.values(times).flat()),warmCommandAckMs:Object.fromEntries(Object.entries(warmTimes).map(([kind,xs])=>[kind,stats(xs)])),ackRows,
      coldFirstFrameMs:stats(cold.slice(1).map(x=>x.firstPrivateFrameMs)),hibernatedCommandAckMs:stats(evictionSamples.map(x=>x.ackMs)),evictionSamples,cold,coldStorage:sql,wallMs:Math.round(performance.now()-beforeStart)}));
  }finally{
    for(const p of peers)try{p.ws.close()}catch{};if(mf)await mf.dispose().catch(()=>{});await rm(persist,{recursive:true,force:true});
  }
}
