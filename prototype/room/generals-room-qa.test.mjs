// Additional local workerd coverage of the real rules, not a toy simulation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
import {createMatch} from '../headless/generated.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const tokenPair=()=>[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const room=(seed,options)=>({seed,options,tokens:tokenPair()});
const cases={
  asymmetric:room(314,{map_size:'tiny',factions:['aztecs','carthage'],location:'black_forest',city_based_supply:true}),
  newTerrain:room(17,{map_size:'tiny',factions:['romans','aztecs'],location:'test',fire:true}),
  openMap:room(43,{map_size:'tiny',factions:['carthage','mongols'],location:'black_forest',fog_of_war:false}),
  larger:room(7,{map_size:'small',factions:['carthage','romans'],location:'black_forest',fire:false}),
  race:room(42,{map_size:'miniature',factions:['mongols','romans'],location:'test'}),
  other:room(17,{map_size:'miniature',factions:['romans','carthage'],location:'black_forest'}),
  incompleteClimate:room(99,{map_size:'tiny',location:'idaho'}),
  disabledFaction:room(99,{map_size:'tiny',factions:['chinese','romans']}),
  cap:room(42,{map_size:'miniature',factions:['mongols','romans'],location:'test'}),
};
function runtime(persist,configs=cases) {
  return new Miniflare({
    modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'generals-worker.mjs'),
    compatibilityDate:'2026-01-01',durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings:{GENERALS_ROOMS:JSON.stringify(configs)}
  });
}
const url=name=>`http://localhost/room/${name}`;
const bearer=(name,side)=>({Authorization:`Bearer ${cases[name].tokens[side]}`});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function get(mf,name,side){
  const response=await mf.dispatchFetch(url(name),{headers:bearer(name,side)});
  assert.equal(response.status,200);
  return await response.json();
}
async function connect(mf,name,side,protocol=false){
  const headers=protocol?{Upgrade:'websocket','Sec-WebSocket-Protocol':`generals.v1, token.${cases[name].tokens[side]}`}:{...bearer(name,side),Upgrade:'websocket'};
  const response=await mf.dispatchFetch(url(name),{headers});
  assert.equal(response.status,101);
  if(protocol)assert.equal(response.headers.get('Sec-WebSocket-Protocol'),'generals.v1');
  const ws=response.webSocket,queue=[],waiters=[];
  ws.addEventListener('message',event=>{
    const message=JSON.parse(event.data);
    const waiter=waiters.shift();
    if(waiter)waiter(message);else queue.push(message);
  });
  ws.accept();
  return {
    ws,queue,send:m=>ws.send(typeof m==='string'||m instanceof ArrayBuffer?m:JSON.stringify(m)),
    receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('message timeout')),20000);
      waiters.push(m=>{clearTimeout(timer);resolve(m)});
    })
  };
}
function checkFrame(frame,side,seq,options){
  assert.equal(frame.type,'state');assert.equal(frame.seq,seq);assert.equal(frame.view.side,side);
  const v=frame.view;
  assert.ok(v.own.every(u=>u.side===side));
  assert.ok(v.enemies.every(u=>u.side!==side&&Object.keys(u).sort().join(',')==='active,at,battle,id,name,quantity,side,sprite,type'&&v.terrain[u.at.x][u.at.y].visible));
  for(const col of v.terrain)for(const tile of col){
    if(!tile.visible)for(const key of ['owner','fire','pillaged','ruined'])assert.ok(!Object.hasOwn(tile,key),key);
  }
  assert.ok(v.actions.every(a=>a.unitId===undefined||v.own.some(u=>u.id===a.unitId)));
  assert.ok(v.recentBattles.every(b=>b.ownUpdates.every(u=>u.side===side)));
  if(v.turn!==side){
    assert.deepEqual(v.actions,[]);
    if(options.fog_of_war!==false)assert.deepEqual(v.enemies,[]);
  }
}
function chooseMove(view,id){
  return view.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>
    Math.abs(a.target.x-view.size.width/2)-Math.abs(b.target.x-view.size.width/2)||
    Math.abs(a.target.y-view.size.height/2)-Math.abs(b.target.y-view.size.height/2)||
    a.target.x-b.target.x||a.target.y-b.target.y)[0];
}
async function closeAll(peers){for(const p of peers)try{p.ws.close()}catch{}}
test('actual authoritative matches across asymmetric factions, climate, and fog, with bounded larger map smoke',{timeout:240000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-matrix-'));
  const mf=runtime(persist);
  let peers=[];
  try{
    for(const name of ['asymmetric','newTerrain','openMap','larger']){
      const cfg=cases[name],ref=createMatch(cfg.seed,cfg.options),start=performance.now();
      peers=[await connect(mf,name,0,true),await connect(mf,name,1)];
      let seq=0,frames=await Promise.all(peers.map(p=>p.receive()));
      let hidden=0,frameBytes=0;
      function validate(){
        for(let side=0;side<2;side++){
          const frame=frames[side];
          checkFrame(frame,side,seq,cfg.options);
          assert.deepEqual(frame.view,ref.observe(side));
          frameBytes=Math.max(frameBytes,Buffer.byteLength(JSON.stringify(frame)));
          const unseen=ref.snapshot().units.filter(u=>u.side!==side&&!frame.view.terrain[u.at.x][u.at.y].visible);
          hidden+=unseen.length;
          assert.ok(unseen.every(u=>!frame.view.enemies.some(e=>e.id===u.id)));
        }
      }
      validate();
      async function act(side,command){
        peers[side].send({seq,command});
        ref.perform(side,command);
        frames=await Promise.all(peers.map(p=>p.receive()));seq++;validate();
      }
      const turnLimit=name==='larger'?2:name==='openMap'?8:25;
      for(let turn=0;turn<turnLimit&&frames[0].view.winner===null;turn++){
        const side=frames[0].view.turn;
        if(turn<2){
          const fire=frames[side].view.actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');
          if(fire)await act(side,fire);
        }
        for(const unit of frames[side].view.own){
          // Two exact historical false-positive overlay cases surfaced by this
          // matrix after enforcing actual path acceptance. The rejected tile
          // must not be advertised and forged requests must leave state intact.
          const badTarget=name==='asymmetric'&&turn===5&&unit.id==='side1_number1'?{x:7,y:4}:
            name==='openMap'&&turn===7&&unit.id==='side1_number0'?{x:8,y:4}:null;
          if(badTarget){
            const bad={kind:'move',unitId:unit.id,target:badTarget};
            assert.ok(!frames[side].view.actions.some(a=>a.kind==='move'&&a.unitId===unit.id&&a.target.x===badTarget.x&&a.target.y===badTarget.y));
            const before=frames[side];
            peers[side].send({seq,command:bad});
            assert.deepEqual(await peers[side].receive(),{type:'error',error:'invalid-action'});
            assert.deepEqual(await get(mf,name,side),before);
            assert.throws(()=>ref.perform(side,bad),/invalid-action/);
          }
          const move=chooseMove(frames[side].view,unit.id);if(move)await act(side,move);
        }
        await act(side,{kind:'endTurn'});
      }
      const winner=frames[0].view.winner;
      assert.equal(winner,frames[1].view.winner);
      if(name==='asymmetric'||name==='newTerrain')assert.notEqual(winner,null,`${name} match ended at bounded turn cap`);
      if(cfg.options.fog_of_war!==false)assert.ok(hidden>0);
      if(cfg.options.fog_of_war===false)assert.ok(frames.every(f=>f.view.terrain.flat().every(t=>t.visible)));
      // Fresh GETs independently recover exactly the current projection.
      assert.deepEqual(await get(mf,name,0),frames[0]);assert.deepEqual(await get(mf,name,1),frames[1]);
      console.log(JSON.stringify({name,seed:cfg.seed,winner,accepted:seq,hiddenChecks:hidden,maxFrameBytes:frameBytes,elapsedMs:Math.round(performance.now()-start)}));
      await closeAll(peers);peers=[];
    }
  }finally{await closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});

test('same-side simultaneous duplicate commands, cross-room credentials and replay reconnect',{timeout:120000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-race-'));
  let mf=runtime(persist),peers=[];
  try{
    for(const [path,headers,status] of [
      ['other',{...bearer('race',0),Upgrade:'websocket'},401],
      ['other',{Upgrade:'websocket','Sec-WebSocket-Protocol':`generals.v1, token.${cases.race.tokens[0]}`},401],
      ['race',{Upgrade:'websocket','Sec-WebSocket-Protocol':`token.${cases.race.tokens[0]}`},401],
      ['does_not_exist',bearer('race',0),401],['__proto__',bearer('race',0),401],
      ['incompleteClimate',bearer('incompleteClimate',0),409],['disabledFaction',bearer('disabledFaction',0),409],
    ]){
      const r=await mf.dispatchFetch(url(path),{headers});assert.equal(r.status,status,path);
    }
    peers=[await connect(mf,'race',0,true),await connect(mf,'race',0),await connect(mf,'race',1),await connect(mf,'other',0)];
    let [a,b,c,other]=await Promise.all(peers.map(p=>p.receive()));
    assert.deepEqual(a,b);
    const move=a.view.actions.find(x=>x.kind==='move');
    assert.ok(move);
    const message={seq:0,command:move};
    peers[0].send(message);peers[1].send(message); // no await between the sends
    [a,b,c]=await Promise.all(peers.slice(0,3).map(p=>p.receive()));
    assert.deepEqual(a,b);assert.equal(a.seq,1);assert.equal(c.seq,1);
    for(let tries=0;tries<100&&!peers.slice(0,2).some(p=>p.queue.length);tries++)await sleep(10);
    const rejections=peers.slice(0,2).flatMap(p=>p.queue.splice(0));
    assert.deepEqual(rejections,[{type:'error',error:'stale-seq'}]);
    assert.deepEqual(peers[3].queue,[]);assert.deepEqual(await get(mf,'other',0),other);
    checkFrame(a,0,1,cases.race.options);checkFrame(c,1,1,cases.race.options);
    assert.deepEqual(a.view.own.find(u=>u.id===move.unitId).plannedTarget,move.target);
    // Different legal commands competing for the same sequence: first wins,
    // and exactly one can change the authoritative plan.
    const competing=a.view.actions.filter(x=>x.kind==='move'&&x.unitId===move.unitId);
    assert.ok(competing.length>=2);
    peers[0].send({seq:1,command:competing[0]});peers[1].send({seq:1,command:competing[1]});
    [a,b,c]=await Promise.all(peers.slice(0,3).map(p=>p.receive()));
    assert.deepEqual(a,b);assert.equal(a.seq,2);assert.equal(c.seq,2);
    for(let tries=0;tries<100&&!peers.slice(0,2).some(p=>p.queue.length);tries++)await sleep(10);
    assert.deepEqual(peers.slice(0,2).flatMap(p=>p.queue.splice(0)),[{type:'error',error:'stale-seq'}]);
    assert.ok(competing.slice(0,2).some(x=>JSON.stringify(x.target)===JSON.stringify(a.view.own.find(u=>u.id===move.unitId).plannedTarget)));
    assert.deepEqual(peers[3].queue,[]);
    assert.equal((await mf.dispatchFetch(url('race')+'?token='+cases.race.tokens[0])).status,401);
    const invalid=[
      [1,{seq:2,command:{kind:'endTurn'}},'wrong-turn'],
      [0,{seq:2,command:{kind:'move',unitId:c.view.own[0].id,target:{x:0,y:0}}},'invalid-action'],
      [0,{seq:-1,command:{kind:'endTurn'}},'stale-seq'],
      [0,{seq:2,command:{kind:'endTurn',side:1}},'invalid-action'],
      [0,'x'.repeat(4097),'malformed'],
      [0,new Uint8Array([1,2,3]).buffer,'malformed'],
    ];
    for(const [side,value,error] of invalid){
      const client=peers[side===0?0:2];
      client.send(value);assert.deepEqual(await client.receive(),{type:'error',error});
    }
    assert.deepEqual(await get(mf,'race',0),a);assert.deepEqual(await get(mf,'race',1),c);
    await closeAll(peers);peers=[];await mf.dispose();
    // Room seed/options are persisted. A changed fixture configuration is not
    // permitted to replace an existing room's rules inputs on reconnect.
    mf=runtime(persist,{...cases,race:{...cases.race,seed:17,options:{...cases.race.options,fire:false}}});
    peers=[await connect(mf,'race',0),await connect(mf,'race',1)];
    assert.deepEqual(await peers[0].receive(),a);assert.deepEqual(await peers[1].receive(),c);
    assert.deepEqual(await get(mf,'other',0),other);
    peers[0].send({seq:0,command:move});assert.deepEqual(await peers[0].receive(),{type:'error',error:'stale-seq'});
    peers[0].send({seq:2,command:{kind:'endTurn'}});
    const next=await Promise.all(peers.map(p=>p.receive()));
    assert.equal(next[0].seq,3);assert.equal(next[1].view.turn,1);
    console.log(JSON.stringify({concurrentAccepted:2,concurrentRejected:2,reconnectedSeq:3,isolatedRoomSeq:0}));
  }finally{await closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});

test('real 500-event prototype load limit and full replay',{skip:process.env.GENERALS_QA_LOAD!=='1',timeout:300000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-limit-'));
  let mf=runtime(persist),peers=[];
  try{
    peers=[await connect(mf,'cap',0)];
    let frame=await peers[0].receive();
    const move=frame.view.actions.find(a=>a.kind==='move');assert.ok(move);
    const start=performance.now();
    for(let seq=0;seq<500;seq++){
      // Re-planning is a real legal command; it keeps this test bounded and
      // avoids relying on whether self-play naturally ends before 500 events.
      peers[0].send({seq,command:move});frame=await peers[0].receive();
      assert.equal(frame.type,'state');assert.equal(frame.seq,seq+1);
    }
    const acceptedMs=Math.round(performance.now()-start);
    peers[0].send({seq:500,command:{kind:'endTurn'}});
    assert.deepEqual(await peers[0].receive(),{type:'error',error:'prototype-event-limit'});
    assert.deepEqual(await get(mf,'cap',0),frame);
    await closeAll(peers);peers=[];await mf.dispose();mf=runtime(persist);
    const restartStart=performance.now();
    peers=[await connect(mf,'cap',0)];
    assert.deepEqual(await peers[0].receive(),frame);
    const replayMs=Math.round(performance.now()-restartStart);
    peers[0].send({seq:500,command:move});
    assert.deepEqual(await peers[0].receive(),{type:'error',error:'prototype-event-limit'});
    console.log(JSON.stringify({accepted:500,acceptedMs,replayMs,frameBytes:Buffer.byteLength(JSON.stringify(frame))}));
  }finally{await closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
