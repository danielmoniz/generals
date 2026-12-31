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
const here=dirname(fileURLToPath(import.meta.url));
const options={map_size:'tiny',fire:true,fog_of_war:true};
const tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const fixture={room:{seed:42,options,tokens}};
function runtime(persist,compact) {
  return new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),
    compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify(fixture),GENERALS_COMPACT_TURNS:compact?'1':'0'}});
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
async function inspectIndex(persist,expectedEvents,corrupt=false,drop=false){
  // Local test fixture only. Inspect the actual persisted SQLite file after
  // workerd is completely disposed; no production/debug mutation endpoint.
  for(const path of await files(persist)){
    if(!path.endsWith('.sqlite'))continue;
    const db=new DatabaseSync(path);
    try{
      const table=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='turn_checkpoints'").get();
      if(!table)continue;
      const count=db.prepare('SELECT COUNT(*) as count FROM events').get().count;
      if(count!==expectedEvents)continue;
      const rows=db.prepare('SELECT through_seq,record FROM turn_checkpoints ORDER BY through_seq').all();
      if(corrupt){
        assert.ok(rows.length);
        const record=JSON.parse(rows[0].record);record.digest='deliberately-corrupted-by-local-test';
        db.prepare('UPDATE turn_checkpoints SET record=? WHERE through_seq=?').run(JSON.stringify(record),rows[0].through_seq);
      }
      if(drop)db.exec('DROP TABLE turn_checkpoints');
      return rows;
    }finally{db.close()}
  }
  throw Error('persisted event/checkpoint DB not found');
}
const chooseMove=(view,id)=>view.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>
  Math.abs(a.target.x-view.size.width/2)-Math.abs(b.target.x-view.size.width/2)||
  Math.abs(a.target.y-view.size.height/2)-Math.abs(b.target.y-view.size.height/2)||a.target.x-b.target.x||a.target.y-b.target.y)[0];

test('same-rules checkpoint migration, corrupted derived index fallback, exact private recovery and continuation',{timeout:180000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-replay-index-'));
  let mf=runtime(persist,false),peers,frames,seq=0;
  const reference=createMatch(42,options);
  function validate(){
    for(let side=0;side<2;side++){
      assert.equal(frames[side].seq,seq);assert.deepEqual(frames[side].view,reference.observe(side));
      const v=frames[side].view;
      assert.ok(v.enemies.every(u=>v.terrain[u.at.x][u.at.y].visible&&!('plannedPath' in u)&&!('supply' in u)));
      assert.ok(v.overlays.enemyMoves.concat(v.overlays.retreatBlocks).every(a=>v.terrain[a.at.x][a.at.y].visible));
      assert.ok(v.overlays.supplyReach.every(p=>v.terrain[p.x][p.y].visible));
    }
  }
  async function open(){peers=[await connect(mf,0),await connect(mf,1)];frames=await Promise.all(peers.map(p=>p.receive()));validate()}
  async function close(){if(peers)for(const p of peers)try{p.ws.close()}catch{};peers=null;await mf.dispose()}
  async function act(side,command){peers[side].send({seq,command});reference.perform(side,command);seq++;
    frames=await Promise.all(peers.map(p=>p.receive()));validate();}
  async function turn(index){
    const side=frames[0].view.turn;
    if(index<2){const fire=frames[side].view.actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');if(fire)await act(side,fire)}
    for(const u of frames[side].view.own){const command=chooseMove(frames[side].view,u.id);if(command)await act(side,command)}
    await act(side,{kind:'endTurn'});
  }
  try{
    await open();
    for(let i=0;i<3;i++)await turn(i);
    const before=structuredClone(frames),eventCount=seq;
    await close();
    assert.equal((await inspectIndex(persist,eventCount,false,true)).length,0);
    // A previously chronological-only room on the SAME rules version can
    // acquire a derived index without changing events or observable state.
    const start=performance.now();mf=runtime(persist,true);await open();
    const migrationMs=Math.round(performance.now()-start);
    assert.deepEqual(frames,before);await close();
    const rows=await inspectIndex(persist,eventCount,true);assert.equal(rows.length,3);
    // A corrupt derived record must fall back to original accepted commands.
    mf=runtime(persist,true);await open();assert.deepEqual(frames,before);await close();
    assert.deepEqual(await inspectIndex(persist,eventCount),rows);
    const coldStart=performance.now();mf=runtime(persist,true);await open();
    const compactMs=Math.round(performance.now()-coldStart);assert.deepEqual(frames,before);
    for(let i=3;i<20&&frames[0].view.winner===null;i++)await turn(i);
    assert.equal(frames[0].view.winner,1);assert.equal(frames[1].view.winner,1);
    console.log(JSON.stringify({migratedEvents:eventCount,checkpoints:rows.length,migrationMs,compactMs,winner:frames[0].view.winner,finalSeq:seq}));
  }finally{
    if(peers)for(const p of peers)try{p.ws.close()}catch{}
    await mf.dispose().catch(()=>{});await rm(persist,{recursive:true,force:true});
  }
});
