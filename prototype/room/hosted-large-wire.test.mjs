import test from 'node:test';
import {decodeWireFrame} from './wire-frame.mjs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Miniflare,createFetchMock} from 'miniflare';
import {createMatch,RULES_HASH} from '../headless/generated.mjs';
import {loadPolicy,mapAllowed} from './security-policy.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const origin='https://generals-private-canary.daniel-moniz.workers.dev',issuer='https://test.cloudflareaccess.com',aud='a'.repeat(64),email='owner@example.invalid';
const base={GENERALS_HOSTED:'1',GENERALS_ALLOWED_ORIGIN:origin,GENERALS_ACCESS_ISSUER:issuer,GENERALS_ACCESS_AUD:aud,GENERALS_ACCESS_EMAILS:email,GENERALS_ACCESS_OWNER_EMAIL:email,GENERALS_SETUP_SECRET:randomBytes(32).toString('hex'),GENERALS_SETUP_EXPIRES_AT_MS:String(Date.now()+3600000),GENERALS_MAX_ROOMS:'2',GENERALS_MAX_MAP_SIZE:'tiny',GENERALS_MAX_EVENTS:'180',GENERALS_MAX_FRAME_BYTES:'262144',GENERALS_ROOM_TTL_MS:'3600000',GENERALS_CAPABILITY_TTL_MS:'3600000'};
const enabled={...base,GENERALS_MAX_MAP_SIZE:'large',GENERALS_WIRE_PACKING:'1',GENERALS_HOSTED_DOMAIN_CANARY:'1',GENERALS_DOMAIN_CHECKPOINTS:'1'};
test('hosted checkpoint configuration denies unsafe combinations',()=>{
  assert.equal(loadPolicy(base).domainCanary,false);
  assert.equal(loadPolicy({...base,GENERALS_DOMAIN_CHECKPOINTS:'1'}).domainCanary,false);
  for(const [key,value] of Object.entries({
    GENERALS_ALLOWED_ORIGIN:'https://elsewhere.workers.dev',GENERALS_ACCESS_EMAILS:email+',guest@example.invalid',
    GENERALS_ACCESS_OWNER_EMAIL:'guest@example.invalid',GENERALS_DOMAIN_CHECKPOINTS:'0',
    GENERALS_COMPACT_TURNS:'0',GENERALS_DOMAIN_CADENCE:'1',GENERALS_WIRE_PACKING:'0',
    GENERALS_MAX_ROOMS:'3',GENERALS_MAX_EVENTS:'181',GENERALS_MAX_FRAME_BYTES:'262145',
    GENERALS_ROOM_TTL_MS:'3600001',GENERALS_CAPABILITY_TTL_MS:'3600001',GENERALS_ROOMS:'{}',
    GENERALS_ACCESS_AUD:'wrong'
  }))assert.throws(()=>loadPolicy({...enabled,[key]:value}),/policy-invalid/,key);
  assert.throws(()=>loadPolicy({...base,GENERALS_MAX_MAP_SIZE:'small'}),/policy-invalid/);
  const policy=loadPolicy(enabled);assert.equal(policy.domainCanary,true);
  const smallPolicy=loadPolicy({...enabled,GENERALS_MAX_MAP_SIZE:'small'});
  assert.equal(mapAllowed({map_size:'small'},smallPolicy),true);assert.equal(mapAllowed({map_size:'medium'},smallPolicy),false);
  assert.throws(()=>loadPolicy({...base,GENERALS_MAX_MAP_SIZE:'medium'}),/policy-invalid/);
  assert.equal(mapAllowed({map_size:'large'},loadPolicy({...enabled,GENERALS_MAX_MAP_SIZE:'large',GENERALS_WIRE_PACKING:'1'})),true);
  for(const size of ['miniature','tiny','small','medium','large'])assert.equal(mapAllowed({map_size:size},policy),['tiny','small','medium','large'].includes(size),size);
});
async function tree(dir){return (await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?tree(join(dir,e.name)):[join(dir,e.name)]))).flat()}
async function inspect(persist,room,mutate){
  for(const path of await tree(persist)){
    if(!path.endsWith('.sqlite'))continue;
    const db=new DatabaseSync(path);
    try{
      if(!db.prepare("SELECT name FROM sqlite_master WHERE name='metadata'").get())continue;
      const meta=db.prepare('SELECT * FROM metadata WHERE room_name=?').get(room);
      if(!meta)continue;
      const has=name=>!!db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(name);
      const checkpoint=has('state_checkpoints')?db.prepare('SELECT * FROM state_checkpoints').all():[];
      const marker=has('domain_checkpoint_room')?db.prepare('SELECT * FROM domain_checkpoint_room').all():[];
      const events=db.prepare('SELECT * FROM events ORDER BY seq').all();
      if(mutate)mutate(db);
      return {meta,checkpoint,marker,events,hasCheckpoint:has('state_checkpoints')};
    }finally{db.close()}
  }
  throw Error('room not found');
}
test('signed hosted path: fresh Large only, eviction and fallback preserve chronology and both views',{timeout:240000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-hosted-domain-'));
  const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
  const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  async function sign(identity){
    const data=enc({alg:'RS256',kid:'test-key'})+'.'+enc({iss:issuer,aud:[aud],email:identity,exp:Math.floor(Date.now()/1000)+600});
    return data+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(data))).toString('base64url');
  }
  const jwt=await sign(email),guest=await sign('guest@example.invalid'),auth={'Cf-Access-Jwt-Assertion':jwt};
  let mf,mock,peers=[],wireShapes=[],maxWire=0;
  async function open(env){
    mock=createFetchMock();mock.disableNetConnect();
    mock.get(issuer).intercept({path:'/cdn-cgi/access/certs',method:'GET'}).reply(200,JSON.stringify({keys:[jwk]}),{headers:{'Content-Type':'application/json'}}).persist();
    mf=new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:join(here,'hosted-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},durableObjectsPersist:persist,bindings:env,fetchMock:mock});
  }
  async function close(){for(const p of peers)try{p.ws.close()}catch{};peers=[];if(mf)await mf.dispose();mf=null;if(mock)await mock.close();mock=null;}
  const options=size=>({map_size:size,location:'test',factions:['mongols','romans'],fire:true,fog_of_war:false,city_based_supply:true});
  async function create(size){
    return mf.dispatchFetch(origin+'/rooms',{method:'POST',headers:{...auth,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({options:options(size)})});
  }
  async function connect(room,token){
    const r=await mf.dispatchFetch(origin+'/room/'+room,{headers:{...auth,Origin:origin,Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token}});
    assert.equal(r.status,101,await (r.status===101?'':r.text()));const ws=r.webSocket,queue=[],waiters=[];
    ws.addEventListener('message',e=>{const next=waiters.shift(),raw=JSON.parse(e.data),data=decodeWireFrame(raw);maxWire=Math.max(maxWire,Buffer.byteLength(e.data));wireShapes.push(raw.wire??0);assert(Buffer.byteLength(e.data)<=262144);next?next(data):queue.push(data)});ws.accept();
    return {ws,receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('frame timeout')),20000);waiters.push(frame=>{clearTimeout(timer);resolve(frame)})})};
  }
  let frames,seq=0,reference;
  async function pair(room,tokens){peers=[await connect(room,tokens[0]),await connect(room,tokens[1])];frames=await Promise.all(peers.map(p=>p.receive()));check()}
  function check(){for(const side of [0,1]){assert.equal(frames[side].seq,seq);assert.deepEqual(frames[side].view,reference.observe(side,true));assert(!('checkpoint' in frames[side]));}}
  async function act(side,command){peers[side].ws.send(JSON.stringify({seq,command}));reference.perform(side,command);seq++;frames=await Promise.all(peers.map(p=>p.receive()));check()}
  async function turns(n){for(let i=0;i<n;i++){const side=frames[0].view.turn;if(frames[side].view.winner!==null)break;for(const u of frames[side].view.own){const command=frames[side].view.actions.find(a=>a.kind==='move'&&a.unitId===u.id);if(command)await act(side,command)}await act(side,{kind:'endTurn'})}}
  try{
    await open(base);let r=await create('tiny');assert.equal(r.status,201);const old=await r.json();await close();
    const untouched=await inspect(persist,old.room);assert.equal(untouched.hasCheckpoint,false);
    await open(enabled);
    for(const path of ['/','/game','/game-client.js','/health','/rooms','/room/'+old.room]){
      assert.equal((await mf.dispatchFetch(origin+path)).status,403);
      assert.equal((await mf.dispatchFetch(origin+path,{headers:{'Cf-Access-Jwt-Assertion':guest}})).status,403);
    }
    const page=await mf.dispatchFetch(origin+'/game',{headers:auth});assert.equal(page.status,200);
    const markup=await page.text();assert.match(markup,/<option value="small">/);assert.match(markup,/<option value="medium">/);assert.match(markup,/<option value="large">/);assert.doesNotMatch(markup,/<option value="miniature">/);
    for(const size of ['miniature'])assert.equal((await create(size)).status,400);
    r=await create('large');assert.equal(r.status,201,await r.clone().text());const fresh=await r.json();await close();
    let oldData=await inspect(persist,old.room);assert.equal(oldData.hasCheckpoint,false);
    let data=await inspect(persist,fresh.room);assert.equal(data.marker[0].rules_hash,RULES_HASH);assert.equal(data.marker[0].room_name,fresh.room);
    reference=createMatch(oldData.meta.seed,JSON.parse(oldData.meta.options),{recordTrace:false,compactTurns:true});
    await open(enabled);await pair(old.room,old.tokens);await turns(4);await close();
    oldData=await inspect(persist,old.room);assert(oldData.events.length>0);assert.equal(oldData.hasCheckpoint,false);
    seq=0;reference=createMatch(data.meta.seed,JSON.parse(data.meta.options),{recordTrace:false,compactTurns:true});
    await open(enabled);await pair(fresh.room,fresh.tokens);await turns(8);
    assert(seq>=10);await mf.unsafeEvictDurableObject('','GeneralsRoom',{name:fresh.room,webSockets:'hibernate'});
    await turns(2);await close();
    data=await inspect(persist,fresh.room);assert.equal(data.checkpoint.length,1);assert(data.checkpoint[0].through_seq>=10);assert(data.events.length===seq);
    await open(enabled);await pair(fresh.room,fresh.tokens);await close();
    const survived=await inspect(persist,fresh.room);assert.equal(survived.checkpoint.length,1);
    await inspect(persist,fresh.room,db=>db.prepare('UPDATE state_checkpoints SET prefix_digest=?').run('bad'));
    await open(enabled);await pair(fresh.room,fresh.tokens);await close();
    const recovered=await inspect(persist,fresh.room);assert.equal(recovered.checkpoint.length,0);assert.deepEqual(recovered.events,data.events);
    // Turning off the checkpoint opt-in keeps same-rules old chronology accessible.
    await open(enabled);await pair(fresh.room,fresh.tokens);await close();
    assert(wireShapes.includes(1)&&wireShapes.includes(0));assert(maxWire<196608);
    console.log(JSON.stringify({maxWire,hostedLargeEvents:seq,oldRoomEvents:oldData.events.length,marker:true,trueHibernation:true,corruptionFallback:true}));
    await open({...enabled,GENERALS_ACCESS_EMAILS:email+',guest@example.invalid'});assert.equal((await mf.dispatchFetch(origin+'/game',{headers:auth})).status,403);
  }finally{await close();await rm(persist,{recursive:true,force:true})}
});
