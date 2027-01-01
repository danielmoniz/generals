import {Miniflare, createFetchMock} from 'miniflare';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
const here=dirname(fileURLToPath(import.meta.url));
import {visualAssets} from './visual-assets.mjs';
test('hosted entry protects actual routes and WebSocket upgrade with signed Access JWT',{timeout:30000},async()=>{
const origin='https://canary.example.workers.dev',issuer='https://example.cloudflareaccess.com',aud='a'.repeat(64),email='owner@example.invalid';
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const data=enc({alg:'RS256',kid:'test-key'})+'.'+enc({iss:issuer,aud:[aud],email,exp:Math.floor(Date.now()/1000)+600});
const jwt=data+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(data))).toString('base64url');
const setup=randomBytes(32).toString('hex');
const mock=createFetchMock();
mock.disableNetConnect();
mock.get(issuer).intercept({path:'/cdn-cgi/access/certs',method:'GET'}).reply(200,JSON.stringify({keys:[jwk]}),{headers:{'Content-Type':'application/json'}}).persist();
const mf=new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:resolve(here,'hosted-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},bindings:{GENERALS_HOSTED:'1',GENERALS_ALLOWED_ORIGIN:origin,GENERALS_ACCESS_ISSUER:issuer,GENERALS_ACCESS_AUD:aud,GENERALS_ACCESS_EMAILS:email,GENERALS_SETUP_SECRET:setup,GENERALS_SETUP_EXPIRES_AT_MS:String(Date.now()+3600000),GENERALS_MAX_ROOMS:'2'},fetchMock:mock});
const auth={'Cf-Access-Jwt-Assertion':jwt};
try{
 const asset='/game-assets/'+Object.keys(visualAssets)[0];assert.ok(Object.keys(visualAssets).length);
 for(const path of ['/','/health','/game','/game-client.js',asset,'/rooms','/room/r_deadbeef']){
  const r=await mf.dispatchFetch(origin+path);assert.equal(r.status,403,path);assert.equal(r.headers.get('cache-control'),'private, no-store');
 }
 for(const path of ['/','/health','/game','/game-client.js',asset]){
  const r=await mf.dispatchFetch(origin+path,{headers:auth});assert.equal(r.status,200,path);assert.equal(r.headers.get('cache-control'),'private, no-store');await r.arrayBuffer();
 }
 const missingSetup=await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers:{...auth,Origin:origin}});assert.equal(missingSetup.status,401);
 const r=await mf.dispatchFetch(origin+'/rooms',{method:'POST',headers:{...auth,Origin:origin,Authorization:'Bearer '+setup,'Content-Type':'application/json'},body:JSON.stringify({options:{map_size:'tiny',fire:true,fog_of_war:true}})});
 assert.equal(r.status,201,await r.clone().text());const {room,tokens}=await r.json();
 const upgradeHeaders={...auth,Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+tokens[0],Origin:origin};
 const bad=await mf.dispatchFetch(origin+'/room/'+room,{headers:{...upgradeHeaders,Origin:'https://evil.invalid'}});assert.equal(bad.status,403);
 const noAuth=await mf.dispatchFetch(origin+'/room/'+room,{headers:{...upgradeHeaders,'Cf-Access-Jwt-Assertion':'fake'}});assert.equal(noAuth.status,403);
 const wrongRole=await mf.dispatchFetch(origin+'/room/'+room,{headers:{...upgradeHeaders,'Sec-WebSocket-Protocol':'generals.v1, token.'+'a'.repeat(64)}});assert.equal(wrongRole.status,401);
 const ws=await mf.dispatchFetch(origin+'/room/'+room,{headers:upgradeHeaders});assert.equal(ws.status,101);assert.equal(ws.headers.get('Sec-WebSocket-Protocol'),'generals.v1');assert.ok(ws.webSocket);ws.webSocket.accept();ws.webSocket.close();
} finally{await mf.dispose();await mock.close()}
});
