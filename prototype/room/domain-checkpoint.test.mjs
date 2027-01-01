import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Miniflare} from 'miniflare';
import {createMatch} from '../headless/generated.mjs';
import {decodeDomainRecord,STORAGE_VERSION} from './domain-storage-codec.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const options={map_size:'tiny',fire:true,fog_of_war:true,city_based_supply:true,location:'test'};
function recordDigest(text){let a=2166136261,b=0x9e3779b9;for(let i=0;i<text.length;i++){const n=text.charCodeAt(i);a=Math.imul(a^n,16777619);b=Math.imul(b^n,2246822519);}return text.length+':'+(a>>>0).toString(16)+':'+(b>>>0).toString(16);}
const tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const fixture={room:{seed:7,options,tokens}};
function runtime(persist,compact,caseFixture=fixture) {
  return new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),
    compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify(caseFixture),GENERALS_COMPACT_TURNS:'1',GENERALS_DOMAIN_CHECKPOINTS:'1'}});
}
async function connect(mf,side){
  const res=await mf.dispatchFetch('http://localhost/room/room',{headers:{Upgrade:'websocket',Authorization:'Bearer '+tokens[side]}});
  if(res.status!==101)throw Error('upgrade failed '+res.status+' '+await res.text());
  const ws=res.webSocket,queue=[],waiters=[];
  ws.addEventListener('message',e=>{const next=waiters.shift(),data=JSON.parse(e.data);next?next(data):queue.push(data);});ws.accept();
  return {ws,send:m=>ws.send(JSON.stringify(m)),receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('message timeout')),20000);waiters.push(m=>{clearTimeout(timer);resolve(m)});
  })};
}
async function files(dir){
  const entries=await readdir(dir,{withFileTypes:true});
  return (await Promise.all(entries.map(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]))).flat();
}
async function inspectDomain(persist,expectedEvents,mutation){
  for(const path of await files(persist)){
    if(!path.endsWith('.sqlite'))continue;
    const db=new DatabaseSync(path);
    try{
      if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='state_checkpoints'").get())continue;
      const events=db.prepare('SELECT seq,side,command FROM events ORDER BY seq').all();if(events.length!==expectedEvents)continue;
      const rows=db.prepare('SELECT through_seq,version,rules_hash,record,record_digest,prefix_digest,compact_digest FROM state_checkpoints').all();
      if(mutation)mutation(db,rows);
      return {rows,events};
    }finally{db.close()}
  }
  throw Error('persisted domain checkpoint DB not found');
}
const chooseMove=(view,id)=>view.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>
  Math.abs(a.target.x-view.size.width/2)-Math.abs(b.target.x-view.size.width/2)||
  Math.abs(a.target.y-view.size.height/2)-Math.abs(b.target.y-view.size.height/2)||a.target.x-b.target.x||a.target.y-b.target.y)[0];

test('local-only domain checkpoint survives true eviction, rejoin, corruption and incompatible-version fallback',{timeout:240000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-domain-checkpoint-'));
  let mf=runtime(persist,true),peers,frames,seq=0;
  const reference=createMatch(7,options,{recordTrace:false,compactTurns:true});
  function validate(){for(const side of [0,1]){assert.equal(frames[side].seq,seq);assert.deepEqual(frames[side].view,reference.observe(side,true));assert(!('checkpoint' in frames[side])&&!('state_checkpoints' in frames[side].view));}}
  async function open(){peers=[await connect(mf,0),await connect(mf,1)];frames=await Promise.all(peers.map(p=>p.receive()));validate();}
  async function close(){if(peers)for(const p of peers)try{p.ws.close()}catch{};peers=null;await mf.dispose();}
  async function act(side,command){peers[side].send({seq,command});reference.perform(side,command);seq++;frames=await Promise.all(peers.map(p=>p.receive()));validate();}
  async function turns(n){for(let i=0;i<n;i++){let side=frames[0].view.turn;if(frames[side].view.winner!==null)break;for(const u of frames[side].view.own){let command=chooseMove(frames[side].view,u.id);if(command)await act(side,command);}await act(side,{kind:'endTurn'});}}
  let lastEvents=null;
  async function checkpointThenCorrupt(mutation){
    await close();const before=await inspectDomain(persist,seq,mutation);assert.equal(before.rows.length,1);assert(before.rows[0].through_seq<=seq);assert(Buffer.byteLength(before.rows[0].record)<786432);lastEvents=before.events;
    mf=runtime(persist,true);await open();await close();const after=await inspectDomain(persist,seq);assert.deepEqual(after.events,lastEvents);assert.equal(after.rows.length,0,'invalid derived checkpoint was not removed');mf=runtime(persist,true);await open();
  }
  try{
    await open();await turns(4);await close();const initial=await inspectDomain(persist,seq);assert.equal(initial.rows.length,1);assert.equal(initial.rows[0].version,STORAGE_VERSION);const storedSeq=initial.rows[0].through_seq;
    // A row from the previously deployed raw v1 writer still restores exactly.
    await inspectDomain(persist,seq,(db,rows)=>{const raw=JSON.stringify(decodeDomainRecord(rows[0].record,rows[0].version));db.prepare('UPDATE state_checkpoints SET version=1,record=?,record_digest=?').run(raw,recordDigest(raw))});
    mf=runtime(persist,true);await open();await close();const valid=await inspectDomain(persist,seq);assert.deepEqual(valid.events,initial.events);assert.equal(valid.rows[0].through_seq,storedSeq,'valid state checkpoint fell back');
    mf=runtime(persist,true);await open();
    // Evict the actual local DO without disconnecting existing peers.
    await mf.unsafeEvictDurableObject('', 'GeneralsRoom',{name:'room',webSockets:'hibernate'});
    let side=frames[0].view.turn,cmd=frames[side].view.actions.find(a=>a.kind==='move');assert(cmd);await act(side,cmd);
    await checkpointThenCorrupt((db)=>{const invalid=JSON.stringify({codec:2,shapes:[['__proto__']],data:[0,1]});db.prepare('UPDATE state_checkpoints SET version=2,record=?,record_digest=?').run(invalid,recordDigest(invalid))});
    await turns(3);await checkpointThenCorrupt((db)=>db.prepare('UPDATE state_checkpoints SET rules_hash=?').run('incompatible-rules'));
    await turns(3);await checkpointThenCorrupt((db)=>db.prepare('UPDATE state_checkpoints SET prefix_digest=?').run('bad-prefix'));
    await turns(3);await checkpointThenCorrupt((db)=>db.prepare('UPDATE turn_checkpoints SET record=? WHERE through_seq=(SELECT MIN(through_seq) FROM turn_checkpoints)').run('{"bad":true}'));
    assert.deepEqual(reference.log.length,seq);console.log(JSON.stringify({seq,validCheckpointSeq:storedSeq,corruptionFallbacks:4,trueHibernation:true}));
  }finally{if(peers)for(const p of peers)try{p.ws.close()}catch{};await mf.dispose().catch(()=>{});await rm(persist,{recursive:true,force:true});}
});

test('domain storage is local opt-in only and cannot be enabled on hosted policy',async()=>{
  const {ensureReplaySchema}=await import('./replay-state.mjs');
  function statements(env){const calls=[];ensureReplaySchema({exec:sql=>calls.push(sql)},env);return calls;}
  assert.equal(statements({}).length,1);
  assert.equal(statements({GENERALS_DOMAIN_CHECKPOINTS:'1',GENERALS_HOSTED:'1'}).length,1);
  assert.equal(statements({GENERALS_DOMAIN_CHECKPOINTS:'1',GENERALS_COMPACT_TURNS:'0'}).length,1);
  assert.equal(statements({GENERALS_DOMAIN_CHECKPOINTS:'1'}).length,2);
});


for(const [size,seed] of [['small',2026],['large',42]])test(size+' Black Forest packed checkpoint writes and survives hibernation and corrupt-record fallback',{timeout:240000},async()=>{
  const options={map_size:size,location:'black_forest',factions:['mongols','romans'],fog_of_war:true,city_based_supply:false,advanced_victory:false};
  const caseFixture={room:{seed,options,tokens}},persist=await mkdtemp(join(tmpdir(),'generals-domain-bridge-'));
  let mf=runtime(persist,true,caseFixture),peers,frames,seq=0;
  const reference=createMatch(seed,options,{recordTrace:false,compactTurns:true});
  function validate(){for(const side of [0,1]){assert.equal(frames[side].seq,seq);assert.deepEqual(frames[side].view,reference.observe(side,true));assert(!('checkpoint' in frames[side])&&!('state_checkpoints' in frames[side].view));}}
  async function open(){peers=[await connect(mf,0),await connect(mf,1)];frames=await Promise.all(peers.map(p=>p.receive()));validate();}
  async function close(){if(peers)for(const p of peers)try{p.ws.close()}catch{};peers=null;await mf.dispose();}
  async function act(side,command){peers[side].send({seq,command});reference.perform(side,command);seq++;frames=await Promise.all(peers.map(p=>p.receive()));validate();}
  async function turns(n,start=0){for(let i=start;i<start+n;i++){const side=reference.snapshot().side;if(i%3===0){const fire=reference.observe(side).actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');if(fire)await act(side,fire);}for(const u of frames[side].view.own){const command=chooseMove(frames[side].view,u.id);if(command)await act(side,command);}await act(side,{kind:'endTurn'});}}
  try{
    await open();await turns(4);await close();
    const initial=await inspectDomain(persist,seq);assert.equal(initial.rows.length,1);
    const canonical=decodeDomainRecord(initial.rows[0].record,initial.rows[0].version);
    if(size==='small')assert(canonical.terrain.flat().some(t=>t.kind==='Bridge'&&t.data.is_supply_route===false));
    if(size==='large')assert.equal(canonical.terrain.flat().length,920);
    assert.equal(initial.rows[0].version,STORAGE_VERSION);
    assert(Buffer.byteLength(initial.rows[0].record)<786432);
    if(size==='large')assert(Buffer.byteLength(JSON.stringify(canonical))>786432);
    assert(initial.rows[0].through_seq>=10);
    mf=runtime(persist,true,caseFixture);await open();
    await mf.unsafeEvictDurableObject('', 'GeneralsRoom',{name:'room',webSockets:'hibernate'});
    await turns(2,4);await close();
    const valid=await inspectDomain(persist,seq);assert.equal(valid.rows.length,1);
    assert(valid.rows[0].through_seq>initial.rows[0].through_seq);assert(Buffer.byteLength(valid.rows[0].record)<786432);
    mf=runtime(persist,true,caseFixture);await open();await close();
    const survived=await inspectDomain(persist,seq);assert.deepEqual(survived.events,valid.events);assert.equal(survived.rows[0].through_seq,valid.rows[0].through_seq);
    await inspectDomain(persist,seq,db=>db.prepare('UPDATE state_checkpoints SET record=?').run('{"broken":true}'));
    mf=runtime(persist,true,caseFixture);await open();await close();
    const recovered=await inspectDomain(persist,seq);assert.deepEqual(recovered.events,survived.events);assert.equal(recovered.rows.length,0);
    console.log(JSON.stringify({bridgeSize:size,bridgeEvents:seq,checkpointSeq:valid.rows[0].through_seq,trueHibernation:true,corruptionFallback:true}));
  }finally{if(peers)for(const p of peers)try{p.ws.close()}catch{};await mf.dispose().catch(()=>{});await rm(persist,{recursive:true,force:true});}
});
