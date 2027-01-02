// Hosted-only second layer after Cloudflare hostname Access. Never trust
// the existence of a header: a direct client can forge it.
import {hostedCustomDomain} from './security-policy.mjs';
const jwtChars=/^[A-Za-z0-9_-]+$/;
const emailPattern=/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const deny=()=>new Response('Access denied',{status:403,headers:{
  'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'
}});
function decode(part) {
  if(!jwtChars.test(part))throw Error('invalid-jwt');
  return Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
}
function object(part) {
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(part)));
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error('invalid-jwt');
  return value;
}
function settings(env) {
  const origin=new URL(env.GENERALS_ALLOWED_ORIGIN);
  const issuer=new URL(env.GENERALS_ACCESS_ISSUER);
  if(origin.protocol!=='https:'||origin.origin!==env.GENERALS_ALLOWED_ORIGIN||
    (!origin.hostname.endsWith('.workers.dev')&&!hostedCustomDomain(env))||origin.port||
    issuer.protocol!=='https:'||issuer.origin!==env.GENERALS_ACCESS_ISSUER||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer.hostname)||issuer.port||
    !/^[a-f0-9]{64}$/.test(env.GENERALS_ACCESS_AUD||''))throw Error('invalid-access-config');
  const emails=String(env.GENERALS_ACCESS_EMAILS||'').split(',').map(s=>s.trim());
  if(!emails.length||emails.some(s=>!emailPattern.test(s)))throw Error('invalid-access-config');
  return {origin:origin.origin,issuer:issuer.origin,audience:env.GENERALS_ACCESS_AUD,emails};
}
// A small, per-isolate key cache reduces authenticated asset overhead. Never
// accept stale keys on network failures. Unknown kids fail until next refresh.
export function createAccessGate({fetchKeys=globalThis.fetch,now=()=>Date.now()}={}) {
  let cache=null,pending=null;
  async function keys(issuer) {
    if(cache?.issuer===issuer&&cache.until>now())return cache.keys;
    if(pending?.issuer===issuer)return pending.promise;
    const promise=(async()=>{
      const response=await fetchKeys(issuer+'/cdn-cgi/access/certs',{redirect:'manual'});
      if(!response.ok)throw Error('keys-unavailable');
      const value=await response.json();
      if(!Array.isArray(value.keys)||!value.keys.length||value.keys.length>20)throw Error('invalid-keys');
      cache={issuer,until:now()+60_000,keys:value.keys};
      return cache.keys;
    })();
    pending={issuer,promise};
    try{return await promise}finally{if(pending?.promise===promise)pending=null}
  }
  return async function authorize(request,env) {
    try {
      const config=settings(env),url=new URL(request.url);
      if(url.origin!==config.origin||url.protocol!=='https:'||url.search)return deny();
      const incomingOrigin=request.headers.get('Origin');
      if(incomingOrigin!==null&&incomingOrigin!==config.origin)return deny();
      if((request.method!=='GET'||request.headers.has('Upgrade'))&&incomingOrigin!==config.origin)return deny();
      const token=request.headers.get('Cf-Access-Jwt-Assertion');
      if(!token||token.length>16384)return deny();
      const parts=token.split('.');
      if(parts.length!==3||parts.some(p=>!jwtChars.test(p)))return deny();
      const header=object(parts[0]),claims=object(parts[1]);
      const validTimes=()=>Number.isSafeInteger(claims.exp)&&claims.exp>now()/1000&&
        (claims.nbf===undefined||(Number.isSafeInteger(claims.nbf)&&claims.nbf<=now()/1000));
      if(header.alg!=='RS256'||typeof header.kid!=='string'||header.kid.length>256||
        header.crit!==undefined||header.b64!==undefined||
        claims.iss!==config.issuer||!Array.isArray(claims.aud)||!claims.aud.includes(config.audience)||
        !validTimes()||!config.emails.includes(claims.email))return deny();
      const candidates=(await keys(config.issuer)).filter(k=>k?.kid===header.kid&&k.kty==='RSA'&&
        (k.alg===undefined||k.alg==='RS256')&&(k.use===undefined||k.use==='sig'));
      if(candidates.length!==1)return deny();
      const key=await crypto.subtle.importKey('jwk',candidates[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
      if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),
        new TextEncoder().encode(parts[0]+'.'+parts[1]))||!validTimes())return deny();
      return null;
    } catch {return deny()}
  }
}
const accessGate=createAccessGate();
// Owner-only administration is a distinct capability from joining a room.
// Only these exact existing core routes may receive the server-held setup key.
function adminRoute(path,method) {
  return (method==='POST'&&(path==='/rooms'||path==='/rooms/cleanup'||
    /^\/rooms\/r_[a-f0-9]{32}\/roles\/[01]\/(rotate|revoke)$/.test(path)))||
    (method==='DELETE'&&/^\/rooms\/r_[a-f0-9]{32}$/.test(path));
}
function ownerAdminRequest(request,env) {
  const path=new URL(request.url).pathname;
  if(!adminRoute(path,request.method))return request;
  try {
    // Gate already verified the signature of this very assertion. Require a
    // separately configured exact owner email; other allowlisted identities
    // may still join rooms using their individual tokens but cannot administer.
    const claims=object(request.headers.get('Cf-Access-Jwt-Assertion').split('.')[1]);
    if(!emailPattern.test(env.GENERALS_ACCESS_OWNER_EMAIL||'')||
      claims.email!==env.GENERALS_ACCESS_OWNER_EMAIL||
      request.headers.get('Origin')!==env.GENERALS_ALLOWED_ORIGIN||
      request.headers.has('Authorization')||request.headers.has('Upgrade')||
      !/^[a-f0-9]{64}$/.test(env.GENERALS_SETUP_SECRET||''))return null;
    const headers=new Headers(request.headers);
    headers.set('Authorization','Bearer '+env.GENERALS_SETUP_SECRET);
    return new Request(request,{headers});
  }catch{return null}
}
// This wrapper is intended exclusively for the hosted entry point.
// Preserve the original WebSocket Response object: reconstructing 101 strips
// upgrade semantics. Other responses may never be cached by a shared cache.
export function protectHostedFetch(handler,gate=accessGate) {
  return async function(request,env,ctx) {
    if(env.GENERALS_HOSTED!=='1')return deny();
    const denied=await gate(request,env);
    if(denied)return denied;
    const internal=ownerAdminRequest(request,env);
    if(!internal)return deny();
    const result=await handler(internal,env,ctx);
    if(result.status===101)return result;
    const headers=new Headers(result.headers);
    headers.set('Cache-Control','private, no-store');
    return new Response(result.body,{status:result.status,statusText:result.statusText,headers});
  }
}
