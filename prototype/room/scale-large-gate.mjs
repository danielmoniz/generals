// Opt-in, bounded local Workerd validation. No deployment or hosted configuration.
// node prototype/room/scale-large-gate.mjs [small42|medium7|medium2026|medium42|large42|large7] [--long-match]
// The long-match case adds deliberate distinct route revisions before the
// original intended move, exercising real accepted events until natural victory.
import assert from 'node:assert/strict';
import {decodeWireFrame} from './wire-frame.mjs';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Miniflare} from 'miniflare';
import {createMatch,restoreDomainMatch,RULES_HASH} from '../headless/generated.mjs';
import RoutePlanner from '../../public/src/route_planner.js';
import {encodeDomainRecord,decodeDomainRecord} from './domain-storage-codec.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const rt={recordTrace:false,compactTurns:true};
const longMatch=process.argv.includes('--long-match');
const FRAME=262144,DOMAIN=786432,MAX_EVENTS=longMatch?500:180;
const cases=[
  ['small42',42,'small','black_forest',['mongols','carthage'],true,20],
  ['medium7',7,'medium','test',['aztecs','romans'],false,18],
  ['medium2026',2026,'medium','black_forest',['carthage','mongols'],true,18],
  ['medium42',42,'medium','black_forest',['mongols','romans'],true,18],
  ['large42',42,'large','black_forest',['mongols','romans'],true,18],
  ['large7',7,'large','test',['aztecs','romans'],false,18],
  ['large42no',42,'large','black_forest',['mongols','romans'],true,18],
  ['large2026no',2026,'large','black_forest',['carthage','mongols'],true,18],
  ['large7no',7,'large','test',['aztecs','romans'],false,18],
  ['large13',13,'large','black_forest',['romans','carthage'],true,18],
];
const bytes=o=>Buffer.byteLength(typeof o==='string'?o:JSON.stringify(o));
const stats=a=>a.length?{n:a.length,p50:+[...a].sort((x,y)=>x-y)[Math.ceil(a.length*.5)-1].toFixed(2),p95:+[...a].sort((x,y)=>x-y)[Math.ceil(a.length*.95)-1].toFixed(2),max:+Math.max(...a).toFixed(2)}:null;
function workerdProcess(){
  let rss=0,ticks=0;
  function walk(pid){try{
    const comm=readFileSync('/proc/'+pid+'/comm','utf8').trim();
    if(comm==='workerd'){
      rss+=Number(readFileSync('/proc/'+pid+'/status','utf8').match(/^VmRSS:\s+(\d+)\s+kB$/m)?.[1]||0);
      const vals=readFileSync('/proc/'+pid+'/stat','utf8').split(') ').at(-1).split(' ');
      ticks+=Number(vals[11])+Number(vals[12]); // local process aggregate user/system ticks, not isolate CPU
    }
    for(const child of readFileSync('/proc/'+pid+'/task/'+pid+'/children','utf8').trim().split(/\s+/))if(/^\d+$/.test(child))walk(child);
  }catch{}}
  walk(process.pid);return {rssKB:rss,ticks};
}
async function files(dir){return (await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]))).flat()}
async function inspect(persist,seq,mutate){
  for(const path of await files(persist))if(path.endsWith('.sqlite')){
    const db=new DatabaseSync(path);
    try{
      if(!db.prepare("SELECT name FROM sqlite_master WHERE name='state_checkpoints'").get())continue;
      const events=db.prepare('SELECT seq,side,command FROM events ORDER BY seq').all();
      if(events.length!==seq)continue;
      const cp=db.prepare('SELECT * FROM state_checkpoints').all(),compact=db.prepare('SELECT * FROM turn_checkpoints ORDER BY through_seq').all();
      if(mutate)mutate(db);
      return {events,cp,compact};
    }finally{db.close()}
  }throw Error('checkpoint database missing');
}
async function run([name,seed,map_size,location,factions,city_based_supply,limit]){
  const options={map_size,location,factions,city_based_supply,advanced_victory:true,fire:true,fog_of_war:!name.endsWith("no")},
    tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')],persist=await mkdtemp(join(tmpdir(),'generals-scale-'));
  const reference=createMatch(seed,options,rt),elapsed=performance.now(),metric={name,seed,options,rulesHash:RULES_HASH,seq:0,turns:0,first:[],wake:[],ack:{move:[],unitAction:[],endTurn:[]},prediction:[],frames:[],domain:[],encoded:[],encodeMs:[],decodeMs:[],compact:[],types:{},hiddenExclusions:0,peakRssKB:0,localCpuTicks:0,restoreChecks:0,missingDomainChecks:0};
  let mf,peers=[],frames,seq=0,processTicks=0;
  function sample(){const w=workerdProcess();metric.peakRssKB=Math.max(metric.peakRssKB,w.rssKB);processTicks=Math.max(processTicks,w.ticks)}
  async function open(){
    mf=new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},durableObjectsPersist:persist,
      bindings:{GENERALS_ROOMS:JSON.stringify({scale:{seed,options,tokens}}),GENERALS_MAX_MAP_SIZE:map_size,GENERALS_MAX_EVENTS:String(MAX_EVENTS),GENERALS_MAX_FRAME_BYTES:String(FRAME),GENERALS_ACTIONS_PER_MINUTE:'1000',GENERALS_COMPACT_TURNS:'1',GENERALS_DOMAIN_CHECKPOINTS:'1',GENERALS_WIRE_PACKING:'1'}});
    await mf.ready;processTicks=0;sample();
    for(const side of [0,1]){
      const start=performance.now(),r=await mf.dispatchFetch('http://localhost/room/scale',{headers:{Upgrade:'websocket',Authorization:'Bearer '+tokens[side]}});
      assert.equal(r.status,101,await (r.status===101?'':r.text()));
      const ws=r.webSocket,queue=[],wait=[];
      ws.addEventListener('message',e=>{const x=decodeWireFrame(JSON.parse(e.data));metric.frames.push(Buffer.byteLength(e.data));assert(Buffer.byteLength(e.data)<=FRAME);wait.length?wait.shift()(x):queue.push(x)});ws.accept();
      const p={ws,recv:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('wire timeout')),60000);wait.push(x=>{clearTimeout(timer);resolve(x)})})};
      peers.push(p);const f=await p.recv();p.first=f;metric.first.push({side,seq,ms:+(performance.now()-start).toFixed(2)});
    }
    frames=peers.map(p=>p.first);check();sample();
  }
  function check(){
    for(const side of [0,1]){
      const f=frames[side],v=f.view;assert.equal(f.seq,seq);assert.equal(v.side,side);assert.deepEqual(v,reference.observe(side,true));
      assert(f.view.terrain.length===v.size.width);
      assert(!('checkpoint' in f)&&!('state_checkpoints' in v));
      assert(v.own.every(u=>u.side===side));
      assert(v.enemies.every(e=>e.side!==side&&v.terrain[e.at.x][e.at.y].visible));
      for(const t of v.terrain.flat())if(!t.visible)for(const k of ['owner','fire','pillaged','ruined','burned','sacked','population','supply'])assert(!Object.hasOwn(t,k));
      if(v.turn!==side){assert.deepEqual(v.actions,[]);assert.equal(v.planning,null)}
      if(v.planning){assert(v.planning.enemies.every(e=>v.terrain[e.at.x][e.at.y].visible));}
      metric.hiddenExclusions+=reference.snapshot().units.filter(u=>u.side!==side&&!v.terrain[u.at.x][u.at.y].visible).length;
    }
  }
  async function close(){
    if(mf){sample();metric.localCpuTicks+=processTicks;for(const p of peers)try{p.ws.close()}catch{};peers=[];await mf.dispose();mf=null;}
  }
  async function act(side,command,waking=false){
    assert(seq<MAX_EVENTS);const v=frames[side].view,u=v.own.find(u=>u.id===command.unitId);let predicted;
    if(command.kind==='move'){const t=performance.now();predicted=RoutePlanner.preview(v.planning,u,command);metric.prediction.push(performance.now()-t);assert(predicted)}
    const start=performance.now();peers[side].ws.send(JSON.stringify({seq,command,requestId:String(seq+1)}));
    const a=await peers[side].recv();assert.equal(a.type,'state',JSON.stringify(a));assert.equal(a.requestId,String(seq+1));const elapsed=performance.now()-start;
    const b=await peers[1-side].recv();assert(!('requestId' in b));delete a.requestId;
    metric.ack[command.kind].push(elapsed);if(waking)metric.wake.push({seq,kind:command.kind,ms:+elapsed.toFixed(2)});
    frames=side===0?[a,b]:[b,a];reference.perform(side,command);seq++;metric.seq=seq;
    check();sample();
    if(predicted){const after=frames[side].view.own.find(x=>x.id===u.id);for(const k of ['plannedPath','plannedTurns','plannedTarget','plannedThisTurn'])assert.deepEqual(after[k],predicted[k]);}
    if(command.kind==='unitAction')metric.types[command.action]=(metric.types[command.action]||0)+1;
    if(command.kind==='endTurn'){
      const checkpoint=reference.exportDomainCheckpoint();metric.domain.push(bytes(checkpoint));if(longMatch){metric.turnActionsBytes=Math.max(metric.turnActionsBytes||0,bytes(checkpoint.game.turn_actions??null));metric.battleReportsBytes=Math.max(metric.battleReportsBytes||0,bytes(checkpoint.game.battle_reports??null));}const start=performance.now(),pack=encodeDomainRecord(checkpoint);metric.encodeMs.push(performance.now()-start);metric.encoded.push(bytes(pack));const decodeStart=performance.now(),decoded=decodeDomainRecord(pack,2);metric.decodeMs.push(performance.now()-decodeStart);assert.equal(JSON.stringify(decoded),JSON.stringify(checkpoint));metric.compact.push(bytes(reference.completedTurns.at(-1)));metric.turns++;
      // If over the storage cap, verify the exact in-memory state still restores. Runtime persistence must skip oversized rows.
      if(map_size==='large'&&metric.turns%6===0){const rebuilt=restoreDomainMatch(seed,options,reference.log,reference.completedTurns,checkpoint,rt);assert.deepEqual(rebuilt.snapshot(),reference.snapshot());metric.restoreChecks++;}
      if(metric.turns%5===0)console.log('PROGRESS '+JSON.stringify({name,seq,turns:metric.turns,lastDomain:metric.domain.at(-1),maxFrame:Math.max(...metric.frames),types:metric.types}));
    }
  }
  async function recover(corrupt=false){
    await close();const data=await inspect(persist,seq,corrupt?db=>db.prepare('UPDATE state_checkpoints SET prefix_digest=?').run('bad'):null);
    if(map_size==='large'&&data.cp.length===0){
      // Larger maps may have no bounded state row; exact compact replay must still restore.
      assert(metric.domain.some(n=>n>DOMAIN),'unexpected missing domain checkpoint');metric.missingDomainChecks++;
      await open();await close();const after=await inspect(persist,seq);assert.equal(after.cp.length,0);assert.deepEqual(after.events,data.events);await open();return;
    }
    assert.equal(data.cp.length,1,'no current domain checkpoint');const cp=data.cp[0];assert.equal(cp.rules_hash,RULES_HASH);
    assert(bytes(cp.record)<=DOMAIN);metric.persistedMax=Math.max(metric.persistedMax||0,bytes(cp.record));
    const rebuilt=restoreDomainMatch(seed,options,reference.log,reference.completedTurns,decodeDomainRecord(cp.record,cp.version),rt);
    assert.deepEqual(rebuilt.snapshot(),reference.snapshot());for(const side of [0,1])assert.deepEqual(rebuilt.observe(side,true),reference.observe(side,true));metric.restoreChecks++;
    await open();await close();const after=await inspect(persist,seq);assert.deepEqual(after.events,data.events);
    assert.equal(after.cp.length,corrupt?0:1,corrupt?'bad checkpoint did not fall back':'valid checkpoint fell back');
    await open();
  }
  const chooseMove=(v,id,i,turn)=>{
    const targets=v.enemies.map(e=>e.at),edge=v.side===0?v.size.width-1:0,lane=(i*3+Math.floor(turn/2))%v.size.height;
    const score=p=>targets.length?Math.min(...targets.map(q=>Math.abs(q.x-p.x)+Math.abs(q.y-p.y))):Math.abs(edge-p.x)+Math.abs(lane-p.y);
    return v.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>score(a.target)-score(b.target)||a.target.x-b.target.x||a.target.y-b.target.y)[0];
  };
  const chooseAction=(v,id,turn)=>{
    const actions=v.actions.filter(a=>a.kind==='unitAction'&&a.unitId===id);
    for(const kind of (turn<4?['start_fire','capture','sack','pillage']:['capture','sack','pillage','start_fire'])){const found=actions.find(a=>a.action===kind);if(found)return found}
  };
  try{
    await open();metric.tiles=frames[0].view.size.width*frames[0].view.size.height;
    for(let turn=0;turn<(longMatch?100:limit)&&frames[0].view.winner===null&&seq<MAX_EVENTS-12;turn++){
      const side=frames[0].view.turn,own=frames[side].view.own;
      let waking=false;
      if([4,9,13].includes(turn)){await mf.unsafeEvictDurableObject('','GeneralsRoom',{name:'scale',webSockets:'hibernate'});waking=true;}
      async function perform(command){if(command){await act(side,command,waking);waking=false;}}
      for(let i=0;i<own.length&&seq<MAX_EVENTS-1;i++){
        const id=own[i].id;
        if(i%2===0&&seq<MAX_EVENTS-2)await perform(chooseAction(frames[side].view,id,turn));
        const intended=chooseMove(frames[side].view,id,i,turn);
        if(longMatch&&intended){
          const alternatives=frames[side].view.actions.filter(a=>a.kind==='move'&&a.unitId===id&&JSON.stringify(a)!==JSON.stringify(intended));
          for(let r=0;r<3&&r<alternatives.length&&seq<MAX_EVENTS-2;r++)await perform(alternatives[(turn*17+r*13)%alternatives.length]);
        }
        if(seq<MAX_EVENTS-1)await perform(intended);
      }
      await perform({kind:'endTurn'});
      if(turn===5)await recover(false);
      if(turn===11)await recover(true);
    }
    metric.winner=frames[0].view.winner;
    if(longMatch)assert(metric.winner!==null&&seq>180&&seq<MAX_EVENTS,'long match must finish beyond old event cap');
    await recover(false);
    assert(metric.domain.length>0&&metric.restoreChecks+metric.missingDomainChecks>=2&&metric.wake.length>0);
    assert(metric.encoded.every(n=>n<=DOMAIN),'a packed boundary snapshot exceeded domain cap');
    assert.deepEqual(reference.log.length,seq);
  }catch(error){metric.error=String(error);throw error}
  finally{
    await close();await rm(persist,{recursive:true,force:true});
    const result={...metric,elapsedMs:Math.round(performance.now()-elapsed),first:metric.first,wake:metric.wake,
      ack:Object.fromEntries(Object.entries(metric.ack).map(([k,v])=>[k,stats(v)])),prediction:stats(metric.prediction),
      maxFrame:Math.max(0,...metric.frames),maxDomain:Math.max(0,...metric.domain),maxEncoded:Math.max(0,...metric.encoded),encodeMs:stats(metric.encodeMs),decodeMs:stats(metric.decodeMs),maxCompact:Math.max(0,...metric.compact),frameCap:FRAME,domainCap:DOMAIN};
    delete result.frames;delete result.domain;delete result.encoded;delete result.compact;
    console.log('SCALE_RESULT '+JSON.stringify(result));
  }
}
for(const c of cases.filter(c=>process.argv[2]?c[0]===process.argv[2]:c[2]!=='large'))try{await run(c)}catch(e){console.error(e);process.exitCode=1;}
