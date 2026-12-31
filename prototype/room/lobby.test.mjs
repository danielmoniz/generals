import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';

const here=dirname(fileURLToPath(import.meta.url));
const base='http://localhost';
const setupSecret=randomBytes(32).toString('hex');
const options={map_size:'tiny',factions:['mongols','romans'],fire:true,fog_of_war:true};
const creationHeaders={Authorization:'Bearer '+setupSecret,'Content-Type':'application/json'};
const tokenHeader=token=>({Authorization:'Bearer '+token});
function runtime(persist,allowSetup=true){
  return new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),
    scriptPath:join(here,'generals-worker.mjs'),compatibilityDate:'2026-01-01',
    durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,
    bindings:{GENERALS_ROOMS:'{}',GENERALS_MAX_ROOMS:'2',...(allowSetup?{GENERALS_SETUP_SECRET:setupSecret}:{})}});
}
const post=(mf,body,headers=creationHeaders)=>mf.dispatchFetch(base+'/rooms',{method:'POST',headers,body});
const create=(mf,options)=>post(mf,JSON.stringify({options}));
const read=(mf,room,token)=>mf.dispatchFetch(base+'/room/'+room,{headers:tokenHeader(token)});
async function connect(mf,room,token){
  const response=await mf.dispatchFetch(base+'/room/'+room,{headers:{
    Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token}});
  assert.equal(response.status,101);
  assert.equal(response.headers.get('Sec-WebSocket-Protocol'),'generals.v1');
  const ws=response.webSocket;
  const queue=[],waiting=[];
  ws.addEventListener('message',e=>{
    const message=JSON.parse(e.data),next=waiting.shift();
    next?next(message):queue.push(message);
  });
  ws.accept();
  return {
    ws,
    receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('timeout')),10000);
      waiting.push(value=>{clearTimeout(timer);resolve(value)});
    }),
    send:message=>ws.send(JSON.stringify(message))
  };
}
function assertCreation(value){
  assert.deepEqual(Object.keys(value).sort(),['room','tokens']);
  assert.match(value.room,/^r_[a-f0-9]{32}$/);
  assert.equal(value.tokens.length,2);
  assert.notEqual(value.tokens[0],value.tokens[1]);
  for(const token of value.tokens)assert.match(token,/^[a-f0-9]{64}$/);
}
function assertFrame(frame,side,tokens){
  assert.equal(frame.type,'state');
  assert.equal(frame.view.side,side);
  assert.ok(frame.view.own.every(unit=>unit.side===side));
  assert.ok(frame.view.enemies.every(unit=>unit.side===1-side));
  // No room secrets or random map seed are part of client state.
  assert.ok(!('seed' in frame)&&!('seed' in frame.view));
  assert.ok(tokens.every(token=>!JSON.stringify(frame).includes(token)));
  if(frame.view.turn!==side&&frame.view.winner===null){
    assert.deepEqual(frame.view.actions,[]);
    assert.deepEqual(frame.view.enemies,[]);
  }
}
test('authorized creation, strict settings, scoped invitations, persistent cap and reconnect',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-lobby-'));
  let mf=runtime(persist),players=[];
  try{
    assert.equal((await post(mf,'{}',{})).status,401);
    assert.equal((await post(mf,'{}',{...creationHeaders,Authorization:'Bearer '+randomBytes(32).toString('hex')})).status,401);
    assert.equal((await mf.dispatchFetch(base+'/rooms',{headers:creationHeaders})).status,405);
    assert.equal((await post(mf,'{}',{Authorization:creationHeaders.Authorization,'Content-Type':'text/plain'})).status,415);
    assert.equal((await post(mf,'x'.repeat(4097))).status,413);
    for(const body of ['{','[]','{}','{"options":[]}','{"options":{},"seed":42}','{"options":{},"token":"fake"}'])
      assert.equal((await post(mf,body)).status,400,body);
    for(const invalid of [{map_size:'bogus'},{factions:['mongols','bogus']},{fire:'yes'},{siege:true},{render_possible_moves:false},{seed:42},{location:'northern_ontario'},{location:'idaho'}]){
      const response=await create(mf,invalid);
      assert.equal(response.status,400,JSON.stringify(invalid));
      assert.deepEqual(await response.json(),{error:'invalid-options'});
    }

    // Concurrent requests contend on two registry slots; only two rooms may
    // be created, even though each room owns a separate Durable Object.
    const responses=await Promise.all([create(mf,options),create(mf,options),create(mf,options)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[201,201,429]);
    const created=await Promise.all(responses.filter(r=>r.status===201).map(async r=>{
      assert.equal(r.headers.get('Cache-Control'),'no-store');
      return r.json();
    }));
    created.forEach(assertCreation);
    const [a,b]=created;
    assert.notEqual(a.room,b.room);
    assert.equal(new Set([...a.tokens,...b.tokens]).size,4);
    assert.equal((await read(mf,a.room,setupSecret)).status,401);
    assert.equal((await read(mf,b.room,a.tokens[0])).status,401);
    assert.equal((await read(mf,a.room,b.tokens[1])).status,401);
    assert.equal((await read(mf,'r_'+randomBytes(16).toString('hex'),a.tokens[0])).status,401);
    assert.equal((await mf.dispatchFetch(base+'/room/'+a.room+'?token='+a.tokens[0])).status,401);
    const wrongUpgrade=await mf.dispatchFetch(base+'/room/'+b.room,{headers:{Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+a.tokens[0]}});
    assert.equal(wrongUpgrade.status,401);
    // Mixed credential sources are refused, even if each is otherwise valid.
    assert.equal((await mf.dispatchFetch(base+'/room/'+a.room,{headers:{...tokenHeader(a.tokens[0]),Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+a.tokens[1]}})).status,401);

    players=await Promise.all(a.tokens.map(token=>connect(mf,a.room,token)));
    const initial=await Promise.all(players.map(p=>p.receive()));
    initial.forEach((frame,side)=>{assert.equal(frame.seq,0);assertFrame(frame,side,a.tokens)});
    players[1].send({seq:0,command:{kind:'endTurn'}});
    assert.deepEqual(await players[1].receive(),{type:'error',error:'wrong-turn'});
    players[0].send({seq:0,command:{kind:'endTurn'},side:1});
    assert.deepEqual(await players[0].receive(),{type:'error',error:'invalid-command'});
    players[0].send({seq:0,command:{kind:'endTurn'}});
    const after=await Promise.all(players.map(p=>p.receive()));
    after.forEach((frame,side)=>{assert.equal(frame.seq,1);assertFrame(frame,side,a.tokens)});
    players[0].send({seq:0,command:{kind:'endTurn'}});
    assert.deepEqual(await players[0].receive(),{type:'error',error:'stale-seq'});
    assert.equal((await (await read(mf,b.room,b.tokens[0])).json()).seq,0);

    // Shut down all isolates and reconnect against the same real SQLite storage.
    for(const p of players)p.ws.close();
    players=[];
    await mf.dispose();
    mf=runtime(persist);
    assert.equal((await create(mf,options)).status,429);
    assert.equal((await read(mf,a.room,b.tokens[0])).status,401);
    players=await Promise.all(a.tokens.map(token=>connect(mf,a.room,token)));
    assert.deepEqual(await Promise.all(players.map(p=>p.receive())),after);
    players[1].send({seq:1,command:{kind:'endTurn'}});
    const resumed=await Promise.all(players.map(p=>p.receive()));
    resumed.forEach((frame,side)=>{assert.equal(frame.seq,2);assertFrame(frame,side,a.tokens)});
  }finally{
    for(const p of players)p.ws.close();
    await mf.dispose();
    await rm(persist,{recursive:true,force:true});
  }
});
test('setup endpoint is unavailable when server setup secret is unset',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-lobby-disabled-'));
  const mf=runtime(persist,false);
  try{assert.equal((await create(mf,options)).status,401);}
  finally{await mf.dispose();await rm(persist,{recursive:true,force:true});}
});
