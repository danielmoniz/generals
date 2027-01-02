import {Miniflare,createFetchMock} from 'miniflare';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {visualAssets} from './visual-assets.mjs';
import {decodeWireFrame} from './wire-frame.mjs';
import {loadPolicy,hostedCustomDomain,mapAllowed} from './security-policy.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const origin='https://generals.danielmoniz.com';
const canary='https://generals-private-canary.daniel-moniz.workers.dev';
const issuer='https://test.cloudflareaccess.com',aud='b'.repeat(64),canaryAud='a'.repeat(64),email='owner@example.invalid';
function config() {return {
  GENERALS_HOSTED:'1',GENERALS_HOSTED_DOMAIN_CANARY:'1',GENERALS_HOSTED_CUSTOM_DOMAIN:'1',
  GENERALS_DOMAIN_CHECKPOINTS:'1',GENERALS_ALLOWED_ORIGIN:origin,GENERALS_ACCESS_ISSUER:issuer,
  GENERALS_ACCESS_AUD:aud,GENERALS_ACCESS_EMAILS:email,GENERALS_ACCESS_OWNER_EMAIL:email,
  GENERALS_SETUP_SECRET:randomBytes(32).toString('hex'),GENERALS_SETUP_EXPIRES_AT_MS:String(Date.now()+3600000),
  GENERALS_MAX_ROOMS:'2',GENERALS_MAX_MAP_SIZE:'large',GENERALS_WIRE_PACKING:'1',
  GENERALS_MAX_EVENTS:'180',GENERALS_MAX_FRAME_BYTES:'262144',
  GENERALS_ROOM_TTL_MS:'3600000',GENERALS_CAPABILITY_TTL_MS:'3600000'
}}
test('custom host is an exact owner-only opt-in with existing private caps',()=>{
  const env=config(),policy=loadPolicy(env);
  assert.equal(hostedCustomDomain(env),true);
  assert.equal(policy.origin,origin);
  assert.equal(policy.domainCanary,true);
  assert.equal(policy.roomLimit,2);
  assert.equal(policy.eventLimit,180);
  assert.equal(policy.frameLimit,262144);
  assert.equal(policy.roomTtl,3600000);
  assert.equal(policy.capabilityTtl,3600000);
  assert.equal(mapAllowed({map_size:'large'},policy),true);
  assert.equal(mapAllowed({map_size:'miniature'},policy),false);
  const legacy={...env,GENERALS_HOSTED_CUSTOM_DOMAIN:undefined,GENERALS_ALLOWED_ORIGIN:canary};
  assert.equal(loadPolicy(legacy).domainCanary,true);
  assert.equal(hostedCustomDomain(legacy),false);
  for(const [key,value] of [
    ['GENERALS_HOSTED','0'],['GENERALS_HOSTED_CUSTOM_DOMAIN',undefined],['GENERALS_HOSTED_CUSTOM_DOMAIN','0'],
    ['GENERALS_HOSTED_CUSTOM_DOMAIN','yes'],['GENERALS_HOSTED_DOMAIN_CANARY','0'],
    ['GENERALS_DOMAIN_CHECKPOINTS','0'],['GENERALS_ALLOWED_ORIGIN',canary],
    ['GENERALS_ALLOWED_ORIGIN',origin+'.evil.invalid'],['GENERALS_ALLOWED_ORIGIN',origin+':8443'],
    ['GENERALS_ALLOWED_ORIGIN',origin+'/'],['GENERALS_ACCESS_EMAILS',email+',guest@example.invalid'],
    ['GENERALS_ACCESS_OWNER_EMAIL','guest@example.invalid'],['GENERALS_ACCESS_AUD','wrong'],
    ['GENERALS_MAX_ROOMS','3'],['GENERALS_MAX_EVENTS','181'],['GENERALS_MAX_FRAME_BYTES','262145'],
    ['GENERALS_ROOM_TTL_MS','3600001'],['GENERALS_CAPABILITY_TTL_MS','3600001'],['GENERALS_WIRE_PACKING','0']
  ]){
    assert.equal(hostedCustomDomain({...env,[key]:value}),false,key);
    assert.throws(()=>loadPolicy({...env,[key]:value}),/policy-invalid/,key);
  }
  const persistent={...env,GENERALS_HOSTED_PERSISTENT_SETUP:'1',GENERALS_SETUP_EXPIRES_AT_MS:undefined};
  assert.equal(hostedCustomDomain(persistent),true);
  assert.equal(loadPolicy(persistent).setupExpiry,null);
  const extended={...persistent,GENERALS_MAX_EVENTS:'500'};
  assert.equal(hostedCustomDomain(extended),true);
  assert.equal(loadPolicy(extended).eventLimit,500);
  assert.equal(loadPolicy(extended).roomTtl,3600000);
  assert.equal(loadPolicy(extended).capabilityTtl,3600000);
  assert.equal(loadPolicy(extended).actionRate,120);
  assert.throws(()=>loadPolicy({...env,GENERALS_MAX_EVENTS:'500'}),/policy-invalid/);
  assert.throws(()=>loadPolicy({...legacy,GENERALS_MAX_EVENTS:'500'}),/policy-invalid/);
  for(const value of ['181','499','501','1000','Infinity','0'])assert.throws(()=>loadPolicy({...extended,GENERALS_MAX_EVENTS:value}),/policy-invalid/,value);
  for(const [key,value] of [['GENERALS_ALLOWED_ORIGIN',canary],['GENERALS_ACCESS_EMAILS',email+',guest@example.invalid'],['GENERALS_HOSTED_PERSISTENT_SETUP','0'],['GENERALS_MAX_ROOMS','3'],['GENERALS_ROOM_TTL_MS','3600001'],['GENERALS_WIRE_PACKING','0']])assert.throws(()=>loadPolicy({...extended,[key]:value}),/policy-invalid/,key);
  assert.equal(loadPolicy({...persistent,GENERALS_SETUP_EXPIRES_AT_MS:'1'}).setupExpiry,null);
  assert.equal(loadPolicy({...env,GENERALS_SETUP_EXPIRES_AT_MS:'1'}).setupExpiry,1);
  assert.throws(()=>loadPolicy({...legacy,GENERALS_HOSTED_PERSISTENT_SETUP:'1'}),/policy-invalid/);
  assert.throws(()=>loadPolicy({...env,GENERALS_HOSTED_PERSISTENT_SETUP:'yes'}),/policy-invalid/);
  assert.throws(()=>loadPolicy({...persistent,GENERALS_HOSTED:'0'}),/policy-invalid/);
  assert.throws(()=>loadPolicy({...persistent,GENERALS_SETUP_SECRET:undefined}),/policy-invalid/);
  for(const [key,value] of [
    ['GENERALS_ALLOWED_ORIGIN',canary],['GENERALS_HOSTED_CUSTOM_DOMAIN','0'],
    ['GENERALS_ACCESS_EMAILS',email+',guest@example.invalid'],['GENERALS_ACCESS_OWNER_EMAIL','guest@example.invalid'],
    ['GENERALS_MAX_ROOMS','3'],['GENERALS_ROOM_TTL_MS','3600001'],['GENERALS_CAPABILITY_TTL_MS','3600001']
  ])assert.throws(()=>loadPolicy({...persistent,[key]:value}),/policy-invalid/,key);
  // No lower-map fallback bypasses the new host's explicit opt-in.
  assert.throws(()=>loadPolicy({...env,GENERALS_HOSTED_CUSTOM_DOMAIN:undefined,GENERALS_HOSTED_DOMAIN_CANARY:undefined,GENERALS_MAX_MAP_SIZE:'tiny'}),/policy-invalid/);
});
test('custom host signed Access, rendered assets, exact origin, Large role isolation and reconnect',{timeout:60000},async()=>{
  // An already expired old setup window must not limit a signed owner on
  // the expressly opted-in custom domain. Access JWT expiration still does.
  const env={...config(),GENERALS_HOSTED_PERSISTENT_SETUP:'1',GENERALS_SETUP_EXPIRES_AT_MS:'1',GENERALS_MAX_EVENTS:'500'},keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
  const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  async function sign(claims={}){
    const input=enc({alg:'RS256',kid:'test-key'})+'.'+enc({iss:issuer,aud:[aud],email,exp:Math.floor(Date.now()/1000)+600,...claims});
    return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(input))).toString('base64url');
  }
  const good=await sign(),wrongAud=await sign({aud:[canaryAud]}),guest=await sign({email:'guest@example.invalid'});
  const expired=await sign({exp:1});
  const auth={'Cf-Access-Jwt-Assertion':good};
  const mock=createFetchMock();mock.disableNetConnect();
  mock.get(issuer).intercept({path:'/cdn-cgi/access/certs',method:'GET'}).reply(200,JSON.stringify({keys:[jwk]}),{headers:{'Content-Type':'application/json'}}).persist();
  const mf=new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:resolve(here,'hosted-worker.mjs'),
    compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],
    durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},bindings:env,fetchMock:mock});
  const sockets=[];
  async function connect(room,token){
    const headers={...auth,Origin:origin,Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+token};
    const r=await mf.dispatchFetch(origin+'/room/'+room,{headers});
    assert.equal(r.status,101);
    const ws=r.webSocket,queue=[],waiters=[];
    sockets.push(ws);
    ws.addEventListener('message',event=>{
      assert(Buffer.byteLength(event.data)<=262144);
      const frame=decodeWireFrame(JSON.parse(event.data)),next=waiters.shift();
      if(next)next(frame);else queue.push(frame);
    });
    ws.accept();
    return {ws,headers,receive:()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('frame timeout')),15000);
      waiters.push(frame=>{clearTimeout(timer);resolve(frame)});
    })};
  }
  try{
    const asset='/game-assets/'+Object.keys(visualAssets)[0];
    assert(Object.keys(visualAssets).length);
    for(const path of ['/','/health','/game','/game-client.js',asset,'/rooms','/room/r_deadbeef']){
      for(const token of [undefined,'fake',wrongAud,guest,expired]){
        const r=await mf.dispatchFetch(origin+path,{headers:token?{'Cf-Access-Jwt-Assertion':token}:{}});
        assert.equal(r.status,403,path);
        assert.equal(r.headers.get('cache-control'),'private, no-store');
      }
      for(const wrongHost of [canary,'https://7a000000-generals-private.daniel-moniz.workers.dev','https://generals.danielmoniz.com.evil.invalid']){
        assert.equal((await mf.dispatchFetch(wrongHost+path,{headers:auth})).status,403,path);
      }
    }
    for(const path of ['/','/health','/game','/game-client.js',asset]){
      const r=await mf.dispatchFetch(origin+path,{headers:auth});
      assert.equal(r.status,200,path);
      assert.equal(r.headers.get('cache-control'),'private, no-store');
      const data=await r.arrayBuffer();
      if(path.endsWith('.js')||path==='/game'){
        const markup=new TextDecoder().decode(data);
        assert(!markup.includes(env.GENERALS_SETUP_SECRET));
        if(path==='/game'){assert.match(markup,/<option value="large">/);assert.doesNotMatch(markup,/<option value="miniature">/);assert.match(markup,/data-hosted-owner="1"/)}
      }
    }
    const options=JSON.stringify({options:{map_size:'large',location:'test',factions:['mongols','romans'],fire:true,fog_of_war:true,city_based_supply:true}});
    const headers={...auth,Origin:origin,'Content-Type':'application/json'};
    for(const denied of [{...headers,Origin:canary},{...headers,'Cf-Access-Jwt-Assertion':wrongAud},
      {...headers,'Cf-Access-Jwt-Assertion':guest},{...headers,'Cf-Access-Jwt-Assertion':expired},{...headers,Authorization:'Bearer '+env.GENERALS_SETUP_SECRET}]){
      assert.equal((await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers:denied,body:options})).status,403);
    }
    const r=await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers,body:options});
    assert.equal(r.status,201,await r.clone().text());
    const {room,tokens}=await r.json();assert.equal(tokens.length,2);assert.notEqual(tokens[0],tokens[1]);
    const [blue,white]=await Promise.all([connect(room,tokens[0]),connect(room,tokens[1])]);
    const first=await Promise.all([blue.receive(),white.receive()]);
    assert.equal(first[0].seq,0);assert.equal(first[1].seq,0);assert.notDeepEqual(first[0].view,first[1].view);
    assert.equal(first[0].view.turn,first[1].view.turn);
    for(const denied of [{...blue.headers,Origin:canary},{...blue.headers,'Cf-Access-Jwt-Assertion':wrongAud},{...blue.headers,'Cf-Access-Jwt-Assertion':guest}]){
      assert.equal((await mf.dispatchFetch(origin+'/room/'+room,{headers:denied})).status,403);
    }
    assert.equal((await mf.dispatchFetch(canary+'/room/'+room,{headers:blue.headers})).status,403);
    const side=first[0].view.turn,[p0,p1]=[blue,white];
    [p0,p1][side].ws.send(JSON.stringify({seq:0,command:{kind:'endTurn'}}));
    const next=await Promise.all([blue.receive(),white.receive()]);
    assert.equal(next[0].seq,1);assert.equal(next[1].seq,1);assert.equal(next[0].view.turn,1-side);
    const reopened=await connect(room,tokens[0]);assert.deepEqual(await reopened.receive(),next[0]);
    // Access and role capabilities remain independent.
    assert.notEqual((await mf.dispatchFetch(origin+'/room/'+room,{headers:{...blue.headers,'Sec-WebSocket-Protocol':'generals.v1, token.'+'0'.repeat(64)}})).status,101);
    const second=await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers,body:options});
    assert.equal(second.status,201);
    const capped=await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers,body:options});
    assert.equal(capped.status,429);assert.deepEqual(await capped.json(),{error:'room-limit'});
    console.log('Private custom host: signed owner-only Large room, both private views, turn and reconnect verified locally');
  } finally {
    for(const ws of sockets)try{ws.close()}catch{}
    await mf.dispose();await mock.close();
  }
});
