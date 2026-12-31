import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { createMatch } from '../headless/generated.mjs';

const path=dirname(fileURLToPath(import.meta.url));
const options={map_size:'tiny',fire:true,fog_of_war:true};
const seed=42;
const tokens=()=>[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const rooms={alpha:{tokens:tokens(),seed,options},other:{tokens:tokens(),seed,options}};
const headers=(side,ws=false,room='alpha')=>({Authorization:`Bearer ${rooms[room].tokens[side]}`,...(ws?{Upgrade:'websocket'}:{})});
function runtime(persist,roomPath=path) {
  return new Miniflare({modules:true,modulesRoot:resolve(roomPath,'../..'),
    scriptPath:join(roomPath,'generals-worker.mjs'),compatibilityDate:'2026-01-01',
    durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify(rooms)}});
}
async function connect(mf,side) {
  const res=await mf.dispatchFetch('http://localhost/room/alpha',{headers:headers(side,true)});
  assert.equal(res.status,101);
  const ws=res.webSocket, queue=[],waiting=[];
  ws.addEventListener('message',e=>{
    const msg=JSON.parse(e.data),next=waiting.shift();
    next?next(msg):queue.push(msg);
  });
  ws.accept();
  const receive=()=>queue.length?Promise.resolve(queue.shift()):
    new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('message timeout')),10000);
      waiting.push(value=>{clearTimeout(timer);resolve(value)});
    });
  return {ws,receive,send:value=>ws.send(typeof value==='string'?value:JSON.stringify(value))};
}
const chooseMove=(view,id)=>view.actions.filter(a=>a.kind==='move'&&a.unitId===id)
  .sort((a,b)=>Math.abs(a.target.x-view.size.width/2)-Math.abs(b.target.x-view.size.width/2)||
  Math.abs(a.target.y-view.size.height/2)-Math.abs(b.target.y-view.size.height/2)||a.target.x-b.target.x||a.target.y-b.target.y)[0];

test('authoritative real match: two independent clients, fog, validation, restart and natural victory',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-real-do-'));
  let mf=runtime(persist), clients, frames, seq=0;
  // Independent deterministic local reference, only used for assertions.
  const reference=createMatch(seed,options);
  const history=[];
  let hiddenChecks=0;
  function validate() {
    for (let side=0;side<2;side++) {
      const frame=frames[side];
      assert.equal(frame.type,'state');assert.equal(frame.seq,seq);
      assert.deepEqual(frame.view,reference.observe(side));
      assert.equal(frame.view.side,side);
      assert.ok(frame.view.own.every(u=>u.side===side));
      assert.ok(frame.view.enemies.every(u=>u.side!==side&&!('plannedTarget' in u)&&!('supply' in u)));
      const actual=reference.snapshot();
      if(frame.view.turn!==side) {
        assert.deepEqual(frame.view.actions,[]);
        assert.deepEqual(frame.view.enemies,[]);
      }
      const invisible=actual.units.filter(u=>u.side!==side&&!frame.view.terrain[u.at.x][u.at.y].visible);
      hiddenChecks+=invisible.length;
      assert.ok(invisible.every(u=>!frame.view.enemies.some(v=>v.id===u.id)));
      assert.ok(frame.view.actions.every(a=>a.unitId===undefined||frame.view.own.some(u=>u.id===a.unitId)));
    }
  }
  async function open(){
    clients=[await connect(mf,0),await connect(mf,1)];
    frames=await Promise.all(clients.map(c=>c.receive()));
    validate();
  }
  async function reject(side,value,error) {
    clients[side].send(value);
    assert.deepEqual(await clients[side].receive(),{type:'error',error});
  }
  async function act(side,command) {
    clients[side].send({seq,command});
    reference.perform(side,command);
    history.push({side,command});
    seq++;
    frames=await Promise.all(clients.map(c=>c.receive()));
    validate();
  }
  try{
    assert.equal((await mf.dispatchFetch('http://localhost/room/alpha')).status,401);
    assert.equal((await mf.dispatchFetch('http://localhost/room/other',{headers:headers(0,true)})).status,401);
    await open();
    await reject(1,{seq,command:{kind:'endTurn'}},'wrong-turn');
    await reject(0,'{','malformed');
    await reject(0,{seq,command:{kind:'endTurn'},side:0},'invalid-command');
    await reject(0,{seq,command:{kind:'move',unitId:-1,target:{x:0,y:0}}},'invalid-action');
    assert.equal((await (await mf.dispatchFetch('http://localhost/room/alpha',{headers:headers(0)})).json()).seq,0);
    for(let turn=0;turn<25&&frames[0].view.winner===null;turn++){
      const side=frames[0].view.turn;
      if(turn<2) {
        const fire=frames[side].view.actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');
        if(fire)await act(side,fire);
      }
      for(const unit of frames[side].view.own){
        const move=chooseMove(frames[side].view,unit.id);
        if(move)await act(side,move);
      }
      const oldSeq=seq;
      await act(side,{kind:'endTurn'});
      await reject(side,{seq:oldSeq,command:{kind:'endTurn'}},'stale-seq');
      if(turn===2&&frames[0].view.winner===null) {
        // The entire runtime is destroyed; SQLite event history reconstructs it.
        for(const c of clients)c.ws.close();
        await mf.dispose(); mf=runtime(persist); await open();
      }
    }
    assert.notEqual(frames[0].view.winner,null);
    assert.equal(frames[0].view.winner,frames[1].view.winner);
    assert.ok(hiddenChecks>0);
    assert.ok(history.some(e=>e.command.action==='start_fire'));
    const other=await mf.dispatchFetch('http://localhost/room/other',{headers:headers(0,false,'other')});
    assert.equal((await other.json()).seq,0);
    // A later rules build must not silently replay persisted history differently.
    const variant=await mkdtemp(join(tmpdir(),'generals-rules-variant-'));
    try {
      const variantRoom=join(variant,'prototype','room'),variantHeadless=join(variant,'prototype','headless');
      await mkdir(variantRoom,{recursive:true});await mkdir(variantHeadless,{recursive:true});
      for(const name of ['generals-worker.mjs','player-page.mjs','visual-assets.mjs','security-policy.mjs','replay-state.mjs'])await copyFile(join(path,name),join(variantRoom,name));
      const generated=await readFile(resolve(path,'../headless/generated.mjs'),'utf8');
      const changed=generated.replace(/export const RULES_HASH="[a-f0-9]+";/,'export const RULES_HASH="changed-rules-build";');
      assert.notEqual(changed,generated);
      await writeFile(join(variantHeadless,'generated.mjs'),changed);
      for(const c of clients)c.ws.close();
      await mf.dispose();mf=runtime(persist,variantRoom);
      const mismatched=await mf.dispatchFetch('http://localhost/room/alpha',{headers:headers(0)});
      assert.equal(mismatched.status,409);
      assert.deepEqual(await mismatched.json(),{error:'rules-version-mismatch'});
      await mf.dispose();mf=runtime(persist);
      await open(); // The original exact rules version still restores.
    } finally {await rm(variant,{recursive:true,force:true})}
    console.log(JSON.stringify({winner:frames[0].view.winner,accepted:seq,hiddenChecks,fire:history.filter(e=>e.command.action==='start_fire').length}));
  }finally{
    if(clients)for(const c of clients)try{c.ws.close()}catch{}
    await mf.dispose();await rm(persist,{recursive:true,force:true});
  }
});
