import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
const here=dirname(fileURLToPath(import.meta.url));
const base='http://localhost',hostedBase='https://private.example';
const key=randomBytes(32).toString('hex');
const wrong=randomBytes(32).toString('hex');
const epoch=1_800_000_000_000;
const options={map_size:'tiny',fire:true,fog_of_war:true};
const bearer=token=>({Authorization:'Bearer '+token});
const createHeaders={...bearer(key),'Content-Type':'application/json'};
function runtime(persist,{now=epoch,overrides={},hosted=false}={}){
  const bindings={GENERALS_ROOMS:'{}',GENERALS_SETUP_SECRET:key,
    GENERALS_SETUP_EXPIRES_AT_MS:String(now+24*60*60*1000),
    GENERALS_TEST_NOW_MS:String(now),GENERALS_MAX_ROOMS:'2',...overrides};
  if(hosted)bindings.GENERALS_HOSTED='1';
  return new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),
    scriptPath:join(here,'generals-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],
    durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
    durableObjectsPersist:persist,bindings});
}
const create=(mf,opts=options,headers=createHeaders,host=base)=>mf.dispatchFetch(host+'/rooms',{method:'POST',headers,body:JSON.stringify({options:opts})});
const read=(mf,room,token,host=base,headers={})=>mf.dispatchFetch(host+'/room/'+room,{headers:{...bearer(token),...headers}});
const admin=(mf,path,method='POST',headers=bearer(key),host=base)=>mf.dispatchFetch(host+'/rooms'+path,{method,headers});
async function expectError(response,status,error){
  assert.equal(response.status,status);
  assert.deepEqual(await response.json(),{error});
}
async function connect(mf,room,token,host=base,headers={}){
  let ws,native=host===base;
  if(native){
    const endpoint=new URL(await mf.ready);
    endpoint.protocol='ws:';
    endpoint.pathname='/room/'+room;
    ws=new WebSocket(endpoint,['generals.v1','token.'+token]);
  }else{
    const res=await mf.dispatchFetch(host+'/room/'+room,{headers:{
      Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token,...headers}});
    assert.equal(res.status,101);
    assert.equal(res.headers.get('Sec-WebSocket-Protocol'),'generals.v1');
    ws=res.webSocket;
  }
  const queue=[],waiters=[];
  ws.addEventListener('message',e=>{
    const value=JSON.parse(e.data), waiter=waiters.shift();
    if(waiter)waiter(value);else queue.push(value);
  });
  const closed=new Promise(resolve=>ws.addEventListener('close',event=>resolve(event)));
  if(native){
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('WebSocket open timeout')),10000);
      ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});
      ws.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('WebSocket open failed'))},{once:true});
    });
    assert.equal(ws.protocol,'generals.v1');
  }else ws.accept();
  const receive=()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('receive timeout')),10000);
    waiters.push(value=>{clearTimeout(timer);resolve(value)});
  });
  return {ws,queue,receive,closed,send:value=>ws.send(typeof value==='string'?value:JSON.stringify(value))};
}
async function closedOrRejected(peer,label='socket'){
  let timer;
  try{
    const result=await Promise.race([
      peer.closed.then(event=>({event})),
      peer.receive().then(message=>({message})),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('close/reject timeout: '+label)),10000)})
    ]);
    if(result.event)assert.equal(result.event.code,1008,label);
    else {
      assert.equal(result.message.type,'error',label);
      assert.ok(['credential-expired-or-revoked','room-expired-or-deleted'].includes(result.message.error),label);
      // On an explicit terminal protocol error, a conforming browser closes
      // its local connection, even if the network close handshake lagged.
      try{peer.ws.close()}catch{}
    }
  }finally{clearTimeout(timer)}
}
function closeAll(peers){for(const peer of peers)try{peer.ws.close()}catch{}}
async function freshRoom(mf){
  const r=await create(mf);assert.equal(r.status,201);
  const value=await r.json();assert.match(value.room,/^r_[a-f0-9]{32}$/);assert.equal(value.tokens.length,2);
  return value;
}
test('role rotation and revocation close existing sockets; expiry and deletion recover quota',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-life-'));
  const overrides={GENERALS_ROOM_TTL_MS:'10000',GENERALS_CAPABILITY_TTL_MS:'3000',GENERALS_MAX_ROOMS:'1'};
  let mf=runtime(persist,{overrides}),peers=[];
  try{
    const created=await freshRoom(mf),{room,tokens}=created;
    await expectError(await create(mf),429,'room-limit');
    const [p0,p1]=await Promise.all(tokens.map(t=>connect(mf,room,t)));peers=[p0,p1];
    assert.equal((await p0.receive()).view.side,0);assert.equal((await p1.receive()).view.side,1);
    const unauthorized=await admin(mf,'/'+room+'/roles/0/rotate','POST',bearer(tokens[0]));
    await expectError(unauthorized,401,'unauthorized');
    const rotate=await admin(mf,'/'+room+'/roles/0/rotate');
    assert.equal(rotate.status,200);
    const rotated=await rotate.json();
    assert.deepEqual(Object.keys(rotated).sort(),['expiresAt','room','side','token']);
    assert.equal(rotated.expiresAt,epoch+3000);assert.notEqual(rotated.token,tokens[0]);
    await closedOrRejected(p0,'rotation');
    await expectError(await read(mf,room,tokens[0]),401,'unauthorized');
    await expectError(await mf.dispatchFetch(base+'/room/'+room+'?token='+rotated.token,{headers:bearer(rotated.token)}),401,'unauthorized');
    await expectError(await mf.dispatchFetch(base+'/room/'+room,{headers:{Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+tokens[0]}}),401,'unauthorized');
    const replacement0=await connect(mf,room,rotated.token);peers.push(replacement0);
    assert.equal((await replacement0.receive()).view.side,0);
    replacement0.send({seq:0,command:{kind:'endTurn'}});
    assert.equal((await replacement0.receive()).seq,1);
    assert.equal((await p1.receive()).seq,1);
    assert.ok(p0.queue.every(message=>message.type!=='state')); // stale role never receives later state
    const revoke=await admin(mf,'/'+room+'/roles/1/revoke');
    assert.deepEqual(await revoke.json(),{room,side:1,revoked:true});
    await closedOrRejected(p1,'revocation');
    await expectError(await read(mf,room,tokens[1]),401,'unauthorized');
    const new1=await (await admin(mf,'/'+room+'/roles/1/rotate')).json();
    const replacement1=await connect(mf,room,new1.token);peers.push(replacement1);
    assert.equal((await replacement1.receive()).seq,1);
    // Advance only this DO's internal local clock; both existing sockets
    // close immediately, without a real-time sleep or runtime restart.
    const namespace=await mf.getDurableObjectNamespace('GENERALS_ROOMS_DO');
    const stub=namespace.getByName(room);
    await stub.setLocalTestClock(epoch+3001);
    await Promise.all([closedOrRejected(replacement0,'capability expiry 0'),closedOrRejected(replacement1,'capability expiry 1')]);
    await expectError(await read(mf,room,rotated.token),401,'unauthorized');
    await expectError(await read(mf,room,new1.token),401,'unauthorized');
    const afterExpiry=await (await admin(mf,'/'+room+'/roles/0/rotate')).json();
    const p0new=await connect(mf,room,afterExpiry.token);peers.push(p0new);
    assert.equal((await p0new.receive()).seq,1);
    await stub.setLocalTestClock(epoch+10001);
    await closedOrRejected(p0new,'room expiry');
    await expectError(await read(mf,room,afterExpiry.token),401,'unauthorized');
    closeAll(peers);peers=[];await mf.dispose();
    mf=runtime(persist,{now:epoch+10001,overrides});
    const cleaned=await (await admin(mf,'/cleanup')).json();
    assert.deepEqual(cleaned,{removed:1,failed:0});
    await expectError(await read(mf,room,afterExpiry.token),401,'unauthorized');
    const next=await freshRoom(mf);
    assert.notEqual(next.room,room);
    const [a,b]=await Promise.all(next.tokens.map(t=>connect(mf,next.room,t)));peers=[a,b];
    await Promise.all(peers.map(p=>p.receive()));
    assert.deepEqual(await (await admin(mf,'/'+next.room,'DELETE')).json(),{room:next.room,deleted:true});
    await Promise.all(peers.map((peer,side)=>closedOrRejected(peer,'delete '+side)));
    await expectError(await read(mf,next.room,next.tokens[0]),401,'unauthorized');
    await freshRoom(mf); // explicit deletion frees the single-slot quota
  }finally{closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
test('abandoned pending slot expires, is removed, and late initialization cannot resurrect it',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-pending-'));
  const overrides={GENERALS_MAX_ROOMS:'1',GENERALS_PENDING_TTL_MS:'1000'};
  let mf=runtime(persist,{overrides});
  try{
    const ns=await mf.getDurableObjectNamespace('GENERALS_ROOMS_DO');
    const reg=ns.getByName('__generals_lobby_registry__');
    const room=await reg.reserveRoom(1,epoch,epoch+10000,epoch+1000);
    await expectError(await create(mf),429,'room-limit');
    await mf.dispose();mf=runtime(persist,{now:epoch+1001,overrides});
    assert.deepEqual(await (await admin(mf,'/cleanup')).json(),{removed:1,failed:0});
    const namespace=await mf.getDurableObjectNamespace('GENERALS_ROOMS_DO');
    const stale=namespace.getByName(room);
    const hashes=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
    const late=await stale.initializeRoom(42,options,hashes,room,epoch+50000,epoch+50000);
    assert.equal(late.ok,false);assert.equal(late.error,'room-unavailable');
    await expectError(await read(mf,room,hashes[0]),401,'unauthorized');
    await freshRoom(mf);
  }finally{await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
test('concurrent duplicate actions, persistent create/action budgets and event bound',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-rate-'));
  const overrides={GENERALS_CREATES_PER_MINUTE:'2',GENERALS_ACTIONS_PER_MINUTE:'2',GENERALS_MAX_EVENTS:'2'};
  let mf=runtime(persist,{overrides}),peers=[];
  try{
    await expectError(await create(mf,{map_size:'bogus'}),400,'invalid-options');
    const {room,tokens}=await freshRoom(mf);
    await expectError(await create(mf),429,'rate-limit');
    peers=[await connect(mf,room,tokens[0]),await connect(mf,room,tokens[0]),await connect(mf,room,tokens[1])];
    const initial=await Promise.all(peers.map(p=>p.receive()));
    assert.deepEqual(initial[0],initial[1]);
    const move=initial[0].view.actions.find(a=>a.kind==='move');assert.ok(move);
    peers[0].send({seq:0,command:move});peers[1].send({seq:0,command:move});
    // Each client observes the one authoritative accepted state. One of the
    // competing clients then receives the stale sequence rejection.
    const frames=await Promise.all(peers.map(p=>p.receive()));
    frames.forEach(frame=>assert.equal(frame.seq,1));
    for(let i=0;i<100&&!peers.slice(0,2).some(p=>p.queue.length);i++)await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(peers.slice(0,2).flatMap(p=>p.queue.splice(0)),[{type:'error',error:'stale-seq'}]);
    peers[0].send({seq:1,command:{kind:'endTurn'}});
    assert.deepEqual(await peers[0].receive(),{type:'error',error:'rate-limit'});
    closeAll(peers);peers=[];await mf.dispose();mf=runtime(persist,{overrides});
    await expectError(await create(mf),429,'rate-limit');
    peers=[await connect(mf,room,tokens[0])];assert.equal((await peers[0].receive()).seq,1);
    peers[0].send({seq:1,command:{kind:'endTurn'}});
    assert.deepEqual(await peers[0].receive(),{type:'error',error:'rate-limit'});
    closeAll(peers);peers=[];await mf.dispose();mf=runtime(persist,{now:epoch+60001,overrides});
    await freshRoom(mf); // creation rate limit resets with time, not process
    peers=[await connect(mf,room,tokens[0]),await connect(mf,room,tokens[1])];
    (await Promise.all(peers.map(p=>p.receive()))).forEach(frame=>assert.equal(frame.seq,1));
    peers[0].send({seq:1,command:{kind:'endTurn'}});
    (await Promise.all(peers.map(p=>p.receive()))).forEach(frame=>assert.equal(frame.seq,2));
    peers[1].send({seq:2,command:{kind:'endTurn'}});
    assert.deepEqual(await peers[1].receive(),{type:'error',error:'prototype-event-limit'});
    assert.equal((await (await read(mf,room,tokens[1])).json()).seq,2);
  }finally{closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
test('hosted policy fails closed: explicit expiry, exact origin, no fixtures, map and socket bounds',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-host-policy-'));
  const now=Date.now();
  const overrides={GENERALS_ALLOWED_ORIGIN:hostedBase,GENERALS_SETUP_EXPIRES_AT_MS:String(now+3600000),
    GENERALS_TEST_NOW_MS:String(now+48*60*60*1000), // hosted mode ignores this
    GENERALS_MAX_SOCKETS_PER_ROLE:'1',GENERALS_MAX_MAP_SIZE:'tiny',
    GENERALS_ROOMS:JSON.stringify({fixture:{tokens:[key,wrong],seed:42,options}})};
  let mf=runtime(persist,{hosted:true,overrides:{...overrides,GENERALS_ALLOWED_ORIGIN:''}}),peers=[];
  const origin={Origin:hostedBase};
  try{
    await expectError(await create(mf,options,{...createHeaders,...origin},hostedBase),503,'policy-invalid');
    await mf.dispose();mf=runtime(persist,{hosted:true,overrides:{...overrides,GENERALS_SETUP_EXPIRES_AT_MS:''}});
    await expectError(await create(mf,options,{...createHeaders,...origin},hostedBase),503,'policy-invalid');
    await mf.dispose();mf=runtime(persist,{hosted:true,overrides});
    await expectError(await create(mf,options,createHeaders,hostedBase),403,'origin-denied');
    await expectError(await create(mf,options,{...createHeaders,Origin:'https://other.example'},hostedBase),403,'origin-denied');
    await expectError(await create(mf,options,{...createHeaders,...origin},'https://other.example'),403,'origin-denied');
    await expectError(await read(mf,'fixture',key,hostedBase),401,'unauthorized');
    assert.equal((await mf.dispatchFetch(hostedBase+'/play')).status,404);
    const page=await mf.dispatchFetch(hostedBase+'/');assert.equal(page.status,200);
    const html=await page.text();assert(!html.includes('id="diagnostic-link"'));
    assert(!html.includes('value="medium"'));assert(!html.includes('value="large"'));
    assert(html.includes('value="tiny" selected'));assert(!html.includes('id="room" value="local"'));
    assert(page.headers.get('Content-Security-Policy').includes('wss://'+new URL(hostedBase).host));
    assert(!page.headers.get('Content-Security-Policy').includes('ws: wss:'));
    await expectError(await mf.dispatchFetch(hostedBase+'/game?token='+key),401,'unauthorized');
    await expectError(await mf.dispatchFetch(hostedBase+'/game',{method:'POST',headers:origin}),405,'method');
    await expectError(await create(mf,{map_size:'medium'},{...createHeaders,...origin},hostedBase),400,'invalid-options');
    const res=await create(mf,options,{...createHeaders,...origin},hostedBase);assert.equal(res.status,201);
    const {room,tokens}=await res.json();
    await expectError(await mf.dispatchFetch(hostedBase+'/room/'+room,{headers:{Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+tokens[0]}}),403,'origin-denied');
    peers=[await connect(mf,room,tokens[0],hostedBase,origin)];await peers[0].receive();
    await expectError(await mf.dispatchFetch(hostedBase+'/room/'+room,{headers:{Upgrade:'websocket',...origin,'Sec-WebSocket-Protocol':'generals.v1, token.'+tokens[0]}}),429,'connection-limit');
    closeAll(peers);peers=[];await mf.dispose();
    mf=runtime(persist,{hosted:true,overrides:{...overrides,GENERALS_SETUP_EXPIRES_AT_MS:String(now-1)}});
    await expectError(await create(mf,options,{...createHeaders,...origin},hostedBase),401,'setup-expired');
    await expectError(await admin(mf,'/'+room+'/roles/0/rotate','POST',{...bearer(key),...origin},hostedBase),401,'setup-expired');
    assert.equal((await read(mf,room,tokens[0],hostedBase)).status,200);
  }finally{closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
test('oversized initial frame is rejected, frees quota, and no secrets escape failure',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-frame-limit-'));
  let mf=runtime(persist,{overrides:{GENERALS_MAX_FRAME_BYTES:'16384',GENERALS_MAX_ROOMS:'1'}});
  try{
    const result=await create(mf,{map_size:'large'});
    await expectError(result,422,'frame-limit');
    await mf.dispose();mf=runtime(persist,{overrides:{GENERALS_MAX_ROOMS:'1'}});
    await freshRoom(mf);
  }finally{await mf.dispose();await rm(persist,{recursive:true,force:true})}
});

test('expiry alarm path removes the dynamic room, persisted match and registry slot',async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-alarm-cleanup-'));
  const overrides={GENERALS_ROOM_TTL_MS:'10000',GENERALS_CAPABILITY_TTL_MS:'10000',GENERALS_MAX_ROOMS:'1'};
  const mf=runtime(persist,{overrides});
  let peers=[];
  try{
    const {room,tokens}=await freshRoom(mf);
    peers=[await connect(mf,room,tokens[0]),await connect(mf,room,tokens[1])];
    await Promise.all(peers.map(peer=>peer.receive()));
    peers[0].send({seq:0,command:{kind:'endTurn'}});
    (await Promise.all(peers.map(peer=>peer.receive()))).forEach(frame=>assert.equal(frame.seq,1));
    const ns=await mf.getDurableObjectNamespace('GENERALS_ROOMS_DO');
    const stub=ns.getByName(room);
    await stub.setLocalTestClock(epoch+10001);
    await Promise.all(peers.map((peer,side)=>closedOrRejected(peer,'alarm expiry '+side)));
    // Invoke the actual alarm handler under the frozen local clock; hosted
    // scheduling uses the real wall clock. No fake cleanup implementation.
    await stub.runLocalExpiryAlarmForTest();
    await expectError(await read(mf,room,tokens[0]),401,'unauthorized');
    assert.deepEqual(await (await admin(mf,'/cleanup')).json(),{removed:0,failed:0});
    await freshRoom(mf);
  }finally{closeAll(peers);await mf.dispose();await rm(persist,{recursive:true,force:true})}
});
