import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccessGate,protectHostedFetch} from './access-gate.mjs';

const origin='https://canary.example.workers.dev',issuer='https://example.cloudflareaccess.com';
const aud='a'.repeat(64), email='owner@example.invalid';
const env={GENERALS_HOSTED:'1',GENERALS_ALLOWED_ORIGIN:origin,GENERALS_ACCESS_ISSUER:issuer,GENERALS_ACCESS_AUD:aud,GENERALS_ACCESS_EMAILS:email};
let ms=1_800_000_000_000;
const signing=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',signing.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
async function sign(claims={},header={},privateKey=signing.privateKey){
  const data=enc({alg:'RS256',kid:'test-key',...header})+'.'+enc({iss:issuer,aud:[aud],email,exp:Math.floor(ms/1000)+120,...claims});
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,new TextEncoder().encode(data));
  return data+'.'+Buffer.from(sig).toString('base64url');
}
function req(path='/',token,options={}) {
  const headers=new Headers(options.headers);
  if(token!==undefined)headers.set('Cf-Access-Jwt-Assertion',token);
  return new Request((options.origin||origin)+path,{method:options.method||'GET',headers});
}
function gate(fetchKeys=async()=>Response.json({keys:[jwk]})){return createAccessGate({now:()=>ms,fetchKeys})}
function forged(token){const parts=token.split('.');parts[1]=enc({iss:issuer,aud:[aud],email,exp:Math.floor(ms/1000)+1000});return parts.join('.')}
test('JWT verifies cryptographic signature, required identity, audience and validity window',async()=>{
  const g=gate(),good=await sign();
  assert.equal(await g(req('/',good),env),null);
  const other=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  for(const token of [undefined,'garbage',good+'.x',forged(good),await sign({}, {},other.privateKey),
    await sign({exp:undefined}),await sign({exp:Math.floor(ms/1000)-1}),await sign({nbf:Math.floor(ms/1000)+1}),
    await sign({aud:['wrong']}),await sign({iss:'https://other.cloudflareaccess.com'}),await sign({email:'stranger@example.invalid'}),
    await sign({}, {alg:'none'}),await sign({}, {kid:'unknown'}),await sign({}, {crit:['custom']})]){
    const denied=await g(req('/',token),env);
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get('Cache-Control'),'private, no-store');
  }
});
test('all routes exact HTTPS origin and same-origin WebSocket/mutation; no query credentials',async()=>{
  const g=gate(),good=await sign();
  for(const path of ['/','/health','/game','/game-client.js','/game-assets/mage.png','/rooms','/room/r_deadbeef']){
    assert.equal((await g(req(path),env)).status,403);
    assert.equal(await g(req(path,good),env),null);
  }
  for(const r of [
    req('/',good,{origin:'http://canary.example.workers.dev'}),
    req('/',good,{origin:'https://preview-canary.example.workers.dev'}),
    req('/?token=x',good),
    req('/',good+','+good),
    req('/room/x',good,{headers:{Upgrade:'websocket'}}),
    req('/room/x',good,{headers:{Upgrade:'websocket',Origin:'https://evil.invalid'}}),
    req('/rooms',good,{method:'POST',headers:{Origin:'https://evil.invalid'}}),
    req('/rooms',good,{method:'POST'})
  ])assert.equal((await g(r,env)).status,403);
  assert.equal(await g(req('/room/x',good,{headers:{Upgrade:'websocket',Origin:origin}}),env),null);
  assert.equal(await g(req('/rooms',good,{method:'POST',headers:{Origin:origin}}),env),null);
  for(const key of ['GENERALS_ACCESS_ISSUER','GENERALS_ACCESS_AUD','GENERALS_ACCESS_EMAILS','GENERALS_ALLOWED_ORIGIN'])
    assert.equal((await g(req('/',good),{...env,[key]:undefined})).status,403);
});
test('JWKS fetch/import failures fail closed; cache expires without stale fallback',async()=>{
  let calls=0,fail=false;
  const start=ms,g=gate(async url=>{
    assert.equal(url,issuer+'/cdn-cgi/access/certs');
    calls++;
    if(fail)throw Error('unavailable');
    return Response.json({keys:[jwk]});
  }),good=await sign();
  assert.equal(await g(req('/',good),env),null);
  assert.equal(await g(req('/game-client.js',good),env),null);
  assert.equal(calls,1);
  fail=true;ms+=60_001;
  assert.equal((await g(req('/',good),env)).status,403);
  assert.equal(calls,2);ms=start;
  assert.equal((await gate(async()=>Response.json({keys:[]}))(req('/',good),env)).status,403);
  assert.equal((await gate(async()=>Response.json({keys:[{...jwk,n:'not-valid'}]}))(req('/',good),env)).status,403);
  assert.equal((await gate(async()=>Response.json({keys:[jwk,jwk]}))(req('/',good),env)).status,403);
});
test('wrapper never invokes handler before valid auth; no-store on every authorized route; missing hosted opt-in denied and upgrade preserved',async()=>{
  let calls=0;
  const upgrade={status:101,webSocket:{}},response=new Response('private',{headers:{'Cache-Control':'public,max-age=3600'}});
  const wrapped=protectHostedFetch(async r=>{calls++;return r.headers.get('Upgrade')==='websocket'?upgrade:response.clone()},gate());
  assert.equal((await wrapped(req('/game-assets/x.png'),env)).status,403);
  assert.equal(calls,0);
  const good=await sign();
  for(const path of ['/health','/game','/game-client.js','/game-assets/x.png','/rooms']){
    const result=await wrapped(req(path,good),env);
    assert.equal(result.headers.get('Cache-Control'),'private, no-store');
  }
  assert.equal(await wrapped(req('/room/x',good,{headers:{Upgrade:'websocket',Origin:origin}}),env),upgrade);
  assert.equal((await wrapped(req('/game-assets/x.png'),{GENERALS_HOSTED:'0'})).status,403);
  assert.equal((await wrapped(req('/game-assets/x.png'),{})).status,403);
});

test('owner administration injects only internal setup credential on exact routes',async()=>{
  const setup='a'.repeat(64),other='other@example.invalid';
  const config={...env,GENERALS_ACCESS_EMAILS:email+','+other,GENERALS_ACCESS_OWNER_EMAIL:email,GENERALS_SETUP_SECRET:setup};
  const owner=await sign(),guest=await sign({email:other});
  const records=[];
  const wrapped=protectHostedFetch(async request=>{
    records.push({path:new URL(request.url).pathname,method:request.method,authorization:request.headers.get('Authorization')});
    return new Response('ok');
  },gate());
  const id='r_'+'f'.repeat(32);
  for(const [path,method] of [['/rooms','POST'],['/rooms/cleanup','POST'],['/rooms/'+id,'DELETE'],
    ['/rooms/'+id+'/roles/0/rotate','POST'],['/rooms/'+id+'/roles/1/revoke','POST']]){
    assert.equal((await wrapped(req(path,owner,{method,headers:{Origin:origin}}),config)).status,200);
    assert.equal(records.at(-1).authorization,'Bearer '+setup);
    const n=records.length;
    for(const token of [guest,'fake',undefined]){
      assert.equal((await wrapped(req(path,token,{method,headers:{Origin:origin}}),config)).status,403);
      assert.equal(records.length,n);
    }
    for(const headers of [{Origin:'https://evil.invalid'},{Origin:origin,Authorization:'Bearer client-token'},
      {Origin:origin,Upgrade:'websocket'}]){
      assert.equal((await wrapped(req(path,owner,{method,headers}),config)).status,403);
      assert.equal(records.length,n);
    }
  }
  for(const [path,method] of [['/room/'+id,'GET'],['/rooms/unknown','DELETE'],['/rooms/cleanup','GET'],
    ['/rooms/'+id+'/roles/2/rotate','POST'],['/rooms/'+id+'/roles/1/rotate/','POST'],['/game','GET']]){
    assert.equal((await wrapped(req(path,owner,{method,headers:{Origin:origin,Authorization:'Bearer player-token'}}),config)).status,200);
    assert.equal(records.at(-1).authorization,'Bearer player-token');
  }
  assert.equal((await wrapped(req('/rooms',owner,{method:'POST',headers:{Origin:origin}}),
    {...config,GENERALS_ACCESS_OWNER_EMAIL:undefined})).status,403);
});
