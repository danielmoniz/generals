// Opt-in real workerd latency/load diagnostics; no hosted account or deployment.
// GENERALS_QA_MAP_LOAD=1 node --test prototype/room/generals-room-load.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
import {createMatch} from '../headless/generated.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const tokenPair=()=>[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const fixtures=[
  {name:'small',seed:42,turnLimit:22,options:{map_size:'small',factions:['mongols','carthage'],location:'black_forest',city_based_supply:true,advanced_victory:true,fire:true}},
  {name:'medium',seed:7,turnLimit:14,options:{map_size:'medium',factions:['aztecs','romans'],location:'test',advanced_victory:true,fire:true}},
  {name:'mediumSupply',seed:2026,turnLimit:12,options:{map_size:'medium',factions:['carthage','mongols'],location:'black_forest',city_based_supply:true,fire:true}},
];
const quantile=(values,p)=>Math.round(values.slice().sort((a,b)=>a-b)[Math.min(values.length-1,Math.ceil(values.length*p)-1)]);
const stats=values=>values.length?{count:values.length,p50:quantile(values,.5),p95:quantile(values,.95),max:quantile(values,1)}:null;
// Linux-only optional local process diagnostics, not hosted isolate measurements.
// Sampling only descendants of this test process avoids unrelated workloads.
function ownWorkerdRSSKB(){
  let sum=0;
  function walk(pid){
    try{
      const comm=readFileSync('/proc/'+pid+'/comm','utf8').trim();
      if(comm==='workerd'){
        const rss=readFileSync('/proc/'+pid+'/status','utf8').match(/^VmRSS:\s+(\d+)\s+kB$/m);
        if(rss)sum+=Number(rss[1]);
      }
      const children=readFileSync('/proc/'+pid+'/task/'+pid+'/children','utf8').trim().split(/\s+/);
      for(const child of children)if(/^\d+$/.test(child))walk(child);
    }catch{}
  }
  walk(process.pid);
  return sum||null;
}
function runtime(persist,config){
  return new Miniflare({
    modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),
    compatibilityDate:'2026-01-01',durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify({load:config})}
  });
}
const roomUrl='http://localhost/room/load';
async function connect(mf,token){
  const response=await mf.dispatchFetch(roomUrl,{headers:{Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token}});
  assert.equal(response.status,101);assert.equal(response.headers.get('Sec-WebSocket-Protocol'),'generals.v1');
  const socket=response.webSocket,queue=[],waiters=[];
  socket.addEventListener('message',e=>{
    const item=JSON.parse(e.data),resolve=waiters.shift();
    resolve?resolve(item):queue.push(item);
  });
  socket.accept();
  return {
    socket,send:command=>socket.send(JSON.stringify(command)),
    receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('load message timeout')),120000);
      waiters.push(item=>{clearTimeout(timer);resolve(item)});
    })
  };
}
async function get(mf,token){
  const start=performance.now();
  const response=await mf.dispatchFetch(roomUrl,{headers:{Authorization:'Bearer '+token}});
  assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');
  const frame=await response.json();return {frame,ms:Math.round(performance.now()-start)};
}
function checkFrame(frame,side,seq){
  assert.equal(frame.type,'state');assert.equal(frame.seq,seq);assert.equal(frame.view.side,side);
  assert.deepEqual(Object.keys(frame).sort(),['seq','type','view']);
  const v=frame.view;
  assert.ok(v.own.every(u=>u.side===side));
  assert.ok(v.enemies.every(u=>u.side!==side&&Object.keys(u).sort().join(',')==='active,at,battle,id,name,quantity,side,sprite,type'&&v.terrain[u.at.x][u.at.y].visible));
  assert.ok(v.actions.every(a=>a.unitId===undefined||v.own.some(u=>u.id===a.unitId)));
  assert.ok(v.recentBattles.every(b=>b.ownUpdates.every(u=>u.side===side)));
  for(const t of v.terrain.flat())if(!t.visible)for(const k of ['owner','fire','pillaged','ruined','burned','sacked','population','supply'])assert.ok(!Object.hasOwn(t,k));
  if(v.turn!==side){assert.deepEqual(v.actions,[]);assert.deepEqual(v.enemies,[])}
}
function chooseMove(v,id,index,turn){
  const visible=v.enemies.map(e=>e.at);
  const edge=v.side===0?v.size.width-1:0;
  const lane=(index*3+Math.floor(turn/2))%v.size.height;
  const score=p=>visible.length?Math.min(...visible.map(q=>Math.abs(q.x-p.x)+Math.abs(q.y-p.y))):Math.abs(edge-p.x)+Math.abs(lane-p.y);
  return v.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>score(a.target)-score(b.target)||a.target.x-b.target.x||a.target.y-b.target.y)[0];
}
function chooseAction(v,id,turn){
  const ranked=turn<2?['start_fire','capture','sack','pillage']:['capture','sack','pillage','start_fire'];
  const actions=v.actions.filter(a=>a.kind==='unitAction'&&a.unitId===id);
  for(const kind of ranked){const found=actions.find(a=>a.action===kind);if(found)return found}
}
function blindRoutes(snapshot,view){
  // Observer only: evaluated after player decisions and never transmitted.
  const hidden=snapshot.units.filter(u=>u.side!==view.side&&!view.terrain[u.at.x][u.at.y].visible);
  const contacts=[];
  for(const u of snapshot.units.filter(u=>u.side===view.side)){
    for(const e of hidden)if(u.path.some(p=>p.x===e.at.x&&p.y===e.at.y))contacts.push({unit:u.id,enemy:e.id,at:e.at});
  }
  return contacts;
}
const closeAll=peers=>{for(const peer of peers)try{peer.socket.close()}catch{}};
for(const scenario of fixtures)test('authoritative extended map workload: '+scenario.name,{
  skip:process.env.GENERALS_QA_MAP_LOAD!=='1'||(process.env.GENERALS_QA_MAP_CASE&&process.env.GENERALS_QA_MAP_CASE!==scenario.name),
  timeout:600000,
},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-map-load-'));
  const config={seed:scenario.seed,options:scenario.options,tokens:tokenPair()};
  let mf=runtime(persist,config),peers=[],frames,seq=0,completedTurns=0;
  const reference=createMatch(config.seed,config.options);
  const latency={move:[],unitAction:[],endTurn:[]},connectedGets=[],replays=[];
  const counts={start_fire:0,capture:0,sack:0,pillage:0,blindRoutes:0,resolvedBlindPairs:0,rainCheckpoints:0,rainFireCheckpoints:0};
  let maxFrameBytes=0,maxRssKB=0,hiddenExclusions=0;
  function validate(oracle=false){
    for(let side=0;side<2;side++){
      const f=frames[side];checkFrame(f,side,seq);
      maxFrameBytes=Math.max(maxFrameBytes,Buffer.byteLength(JSON.stringify(f)));
      if(oracle){
        assert.deepEqual(f.view,reference.observe(side));
        hiddenExclusions+=reference.snapshot().units.filter(u=>u.side!==side&&!f.view.terrain[u.at.x][u.at.y].visible).length;
      }
    }
    maxRssKB=Math.max(maxRssKB,ownWorkerdRSSKB()||0);
  }
  async function open(){
    peers=[await connect(mf,config.tokens[0]),await connect(mf,config.tokens[1])];
    frames=await Promise.all(peers.map(p=>p.receive()));validate(true);
  }
  async function act(side,command){
    const start=performance.now();
    peers[side].send({seq,command});
    const acting=await peers[side].receive();
    if(acting.type==='error')throw new Error('command rejected at seq '+seq+' '+JSON.stringify(command)+': '+acting.error);
    const waiting=await peers[1-side].receive();
    frames=side===0?[acting,waiting]:[waiting,acting];
    latency[command.kind].push(performance.now()-start);
    seq++;
    reference.perform(side,command); // independent verification, outside timed interval
    validate(command.kind==='endTurn');
    if(command.kind==='unitAction')counts[command.action]++;
  }
  async function recreate(){
    const saved=frames;
    closeAll(peers);peers=[];await mf.dispose();
    const launch=performance.now();mf=runtime(persist,config);await mf.ready;
    const bootMs=Math.round(performance.now()-launch);
    const first=await get(mf,config.tokens[0]);assert.deepEqual(first.frame,saved[0]);
    const repeat=await get(mf,config.tokens[0]);assert.deepEqual(repeat.frame,saved[0]);
    replays.push({seq,bootMs,replayAndGetMs:first.ms,repeatGetWithoutSocketsMs:repeat.ms});
    console.log(JSON.stringify({scenario:scenario.name,replay:replays.at(-1)}));
    await open();assert.deepEqual(frames,saved);
    const connected=await get(mf,config.tokens[0]);assert.deepEqual(connected.frame,saved[0]);connectedGets.push(connected.ms);
  }
  try{
    await mf.ready;
    const initial=await get(mf,config.tokens[0]);
    await open();assert.deepEqual(initial.frame,frames[0]);
    connectedGets.push((await get(mf,config.tokens[0])).ms);
    for(let turn=0;turn<scenario.turnLimit&&frames[0].view.winner===null;turn++){
      const side=frames[0].view.turn;
      const own=frames[side].view.own;
      for(let i=0;i<own.length;i++){
        const id=own[i].id,actionFirst=Math.floor(turn/2)%2===0;
        async function localAction(){const a=chooseAction(frames[side].view,id,turn);if(a)await act(side,a)}
        async function move(){const a=chooseMove(frames[side].view,id,i,turn);if(a)await act(side,a)}
        if(actionFirst){await localAction();await move()}else{await move();await localAction()}
      }
      const blind=blindRoutes(reference.snapshot(),frames[side].view);
      counts.blindRoutes+=blind.length;
      const startTrace=reference.trace.length;
      await act(side,{kind:'endTurn'});
      completedTurns++;
      const checkpoints=reference.trace.slice(startTrace);
      const resolved=new Set();
      for(const s of checkpoints){
        if(s.weather.rain)counts.rainCheckpoints++;
        if(s.weather.rain&&s.fires.length)counts.rainFireCheckpoints++;
        for(const contact of blind)if(s.battles.some(b=>
          b.at.x===contact.at.x&&b.at.y===contact.at.y&&
          (b.attackers.includes(contact.unit)&&b.defenders.includes(contact.enemy)||
           b.defenders.includes(contact.unit)&&b.attackers.includes(contact.enemy))))resolved.add(contact.unit+'|'+contact.enemy);
      }
      counts.resolvedBlindPairs+=resolved.size;
      if(completedTurns===4||completedTurns===9){
        await recreate();
      }
      if(completedTurns%4===0)console.log(JSON.stringify({scenario:scenario.name,
        progressTurns:completedTurns,seq,winner:frames[0].view.winner,maxFrameBytes,
        counts,latencyMs:Object.fromEntries(Object.entries(latency).map(([k,v])=>[k,stats(v)]))}));
    }
    assert.equal(frames[0].view.winner,frames[1].view.winner);
    assert.ok(completedTurns>=4||frames[0].view.winner!==null);
    await recreate();
    const result={scenario:scenario.name,seed:config.seed,size:frames[0].view.size,completedTurns,winner:frames[0].view.winner,commands:seq,
      counts,hiddenExclusions,maxFrameBytes,initialColdGetMs:initial.ms,connectedGet:stats(connectedGets),replays,
      latencyMs:Object.fromEntries(Object.entries(latency).map(([k,v])=>[k,stats(v)])),
      localWorkerdObservedPeakRssKB:maxRssKB||null};
    console.log('LOAD_RESULT '+JSON.stringify(result));
  }catch(error){
    console.log('LOAD_FAILURE '+JSON.stringify({scenario:scenario.name,seq,completedTurns,counts,
      maxFrameBytes,maxRssKB,replays,latencyMs:Object.fromEntries(Object.entries(latency).map(([k,v])=>[k,stats(v)])),error:String(error)}));
    throw error;
  }finally{closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
