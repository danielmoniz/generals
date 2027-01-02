// Bounded private-host policy. No deployment or external dependencies.
export const tokenPattern=/^[a-f0-9]{64}$/;
const minute=60_000,hour=60*minute;
const validEpoch=n=>Number.isSafeInteger(n)&&n>0;
function bounded(env,key,fallback,min,max,hosted){
  if(env[key]===undefined||env[key]==='')return fallback;
  const value=Number(env[key]);
  if(Number.isSafeInteger(value)&&value>=min&&value<=max)return value;
  if(hosted)throw Error('policy-invalid');
  return fallback;
}
const originalCanaryOrigin='https://generals-private-canary.daniel-moniz.workers.dev';
const privateCustomOrigin='https://generals.danielmoniz.com';
// The longer cap is an explicit, exact owner-only persistent-domain opt-in.
// Keep the old canary and legacy custom bindings accepted at 180.
const shortHostedEvents=180,longHostedEvents=500;
function allowedCanaryEventLimit(env,custom,persistent){
  return env.GENERALS_MAX_EVENTS===String(shortHostedEvents)||(
    custom==='1'&&persistent==='1'&&env.GENERALS_MAX_EVENTS===String(longHostedEvents));
}
// Explicit choice of one private hostname, not a general-purpose host allowlist.
// Runtime config is not proof of edge Access: verify the exact hostname policy
// and distinct app audience separately before deployment.
export function hostedDomainCanary(env) {
  if(env.GENERALS_HOSTED!=='1'||env.GENERALS_HOSTED_DOMAIN_CANARY!=='1')return false;
  const owner=env.GENERALS_ACCESS_OWNER_EMAIL||'';
  const custom=env.GENERALS_HOSTED_CUSTOM_DOMAIN;
  const persistent=env.GENERALS_HOSTED_PERSISTENT_SETUP;
  if(![undefined,'','0','1'].includes(custom)||![undefined,'','0','1'].includes(persistent)||
    (persistent==='1'&&custom!=='1'))return false;
  return env.GENERALS_DOMAIN_CHECKPOINTS==='1'&&env.GENERALS_COMPACT_TURNS!=='0'&&
    env.GENERALS_DOMAIN_CADENCE!=='1'&&
    env.GENERALS_ALLOWED_ORIGIN===(custom==='1'?privateCustomOrigin:originalCanaryOrigin)&&
    /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.GENERALS_ACCESS_ISSUER||'')&&
    /^[a-f0-9]{64}$/.test(env.GENERALS_ACCESS_AUD||'')&&
    /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(owner)&&env.GENERALS_ACCESS_EMAILS===owner&&
    env.GENERALS_MAX_ROOMS==='2'&&(['tiny','small','medium'].includes(env.GENERALS_MAX_MAP_SIZE)||(env.GENERALS_MAX_MAP_SIZE==='large'&&env.GENERALS_WIRE_PACKING==='1'))&&
    allowedCanaryEventLimit(env,custom,persistent)&&env.GENERALS_MAX_FRAME_BYTES==='262144'&&
    env.GENERALS_ROOM_TTL_MS==='3600000'&&env.GENERALS_CAPABILITY_TTL_MS==='3600000'&&
    !env.GENERALS_ROOMS&&tokenPattern.test(env.GENERALS_SETUP_SECRET||'')&&
    (persistent==='1'||validEpoch(Number(env.GENERALS_SETUP_EXPIRES_AT_MS)));
}
// The access layer checks the same narrow opt-in independently of the request
// dispatcher, including exact owner identity, map and room/transport caps.
export function hostedCustomDomain(env) {
  return env.GENERALS_HOSTED_CUSTOM_DOMAIN==='1'&&hostedDomainCanary(env);
}
export function loadPolicy(env) {
  if(![undefined,'','0','1'].includes(env.GENERALS_HOSTED))throw Error('policy-invalid');
  const hosted=env.GENERALS_HOSTED==='1';
  const domainCanary=hostedDomainCanary(env);
  const persistent=env.GENERALS_HOSTED_PERSISTENT_SETUP;
  if(![undefined,'','0','1'].includes(persistent)||
    (persistent==='1'&&!hostedCustomDomain(env)))throw Error('policy-invalid');
  const persistentSetup=persistent==='1';
  if(hosted&&env.GENERALS_HOSTED_DOMAIN_CANARY==='1'&&!domainCanary)throw Error('policy-invalid');
  if((env.GENERALS_HOSTED_CUSTOM_DOMAIN==='1'||(hosted&&env.GENERALS_ALLOWED_ORIGIN===privateCustomOrigin))&&!hostedCustomDomain(env))
    throw Error('policy-invalid');
  let origin=null;
  if(hosted){
    try {
      const u=new URL(env.GENERALS_ALLOWED_ORIGIN);
      if(u.protocol!=='https:'||u.origin!==env.GENERALS_ALLOWED_ORIGIN)throw Error();
      origin=u.origin;
    } catch {throw Error('policy-invalid')}
    if(!tokenPattern.test(env.GENERALS_SETUP_SECRET||'')||
      (!persistentSetup&&!validEpoch(Number(env.GENERALS_SETUP_EXPIRES_AT_MS))))throw Error('policy-invalid');
  }
  const roomTtl=bounded(env,'GENERALS_ROOM_TTL_MS',24*hour,hosted?minute:1,hosted?24*hour:7*24*hour,hosted);
  const capabilityTtl=bounded(env,'GENERALS_CAPABILITY_TTL_MS',8*hour,hosted?minute:1,hosted?24*hour:7*24*hour,hosted);
  const mapSizes=['miniature','tiny','small','medium','large'];
  const mapMax=env.GENERALS_MAX_MAP_SIZE||(hosted?'tiny':'large');
  if(!mapSizes.includes(mapMax)||(hosted&&mapSizes.indexOf(mapMax)>(domainCanary?(env.GENERALS_WIRE_PACKING==='1'?4:3):1)))throw Error('policy-invalid');
  return {
    hosted,domainCanary,wirePacking:env.GENERALS_WIRE_PACKING==='1',origin,mapSizes,mapMax,roomTtl,capabilityTtl,
    setupExpiry:persistentSetup||env.GENERALS_SETUP_EXPIRES_AT_MS===undefined?null:Number(env.GENERALS_SETUP_EXPIRES_AT_MS),
    pendingTtl:bounded(env,'GENERALS_PENDING_TTL_MS',2*minute,hosted?30_000:1,5*minute,hosted),
    roomLimit:bounded(env,'GENERALS_MAX_ROOMS',hosted?6:16,1,hosted?12:64,hosted),
    createRate:bounded(env,'GENERALS_CREATES_PER_MINUTE',hosted?6:24,1,hosted?12:120,hosted),
    adminRate:bounded(env,'GENERALS_ADMIN_PER_MINUTE',hosted?12:30,1,hosted?30:120,hosted),
    actionRate:bounded(env,'GENERALS_ACTIONS_PER_MINUTE',120,1,hosted?120:1000,hosted),
    eventLimit:bounded(env,'GENERALS_MAX_EVENTS',hosted?shortHostedEvents:longHostedEvents,1,
      hosted&&!(domainCanary&&persistentSetup)?200:longHostedEvents,hosted),
    frameLimit:bounded(env,'GENERALS_MAX_FRAME_BYTES',hosted?262144:1048576,16384,hosted?262144:4194304,hosted),
    socketsPerRole:bounded(env,'GENERALS_MAX_SOCKETS_PER_ROLE',hosted?2:4,1,hosted?2:8,hosted)
  };
}
export function clock(env){
  // Explicitly local-only deterministic clock for emulator tests. A hosted
  // binding can never replace the real wall clock.
  const simulated=Number(env.GENERALS_TEST_NOW_MS);
  return env.GENERALS_HOSTED!=='1'&&validEpoch(simulated)?simulated:Date.now();
}
export function originAllowed(request,policy){
  if(!policy.hosted)return true;
  if(new URL(request.url).origin!==policy.origin)return false;
  const origin=request.headers.get('Origin');
  if(origin!==null&&origin!==policy.origin)return false;
  // Browsers send Origin on mutations and WebSockets. Non-browser clients
  // must explicitly supply the configured origin for those operations too.
  if(request.method!=='GET'||request.headers.get('Upgrade')?.toLowerCase()==='websocket')
    return origin===policy.origin;
  return true;
}
export function mapAllowed(options,policy){
  const size=options.map_size??'tiny';
  return (!policy.domainCanary||(size!=='miniature'&&(size!=='large'||policy.wirePacking)))&&policy.mapSizes.includes(size)&&policy.mapSizes.indexOf(size)<=policy.mapSizes.indexOf(policy.mapMax);
}
export function utf8Length(text){return new TextEncoder().encode(text).byteLength}
