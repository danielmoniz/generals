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
export function loadPolicy(env) {
  if(![undefined,'','0','1'].includes(env.GENERALS_HOSTED))throw Error('policy-invalid');
  const hosted=env.GENERALS_HOSTED==='1';
  let origin=null;
  if(hosted){
    try {
      const u=new URL(env.GENERALS_ALLOWED_ORIGIN);
      if(u.protocol!=='https:'||u.origin!==env.GENERALS_ALLOWED_ORIGIN)throw Error();
      origin=u.origin;
    } catch {throw Error('policy-invalid')}
    if(!tokenPattern.test(env.GENERALS_SETUP_SECRET||'')||
      !validEpoch(Number(env.GENERALS_SETUP_EXPIRES_AT_MS)))throw Error('policy-invalid');
  }
  const roomTtl=bounded(env,'GENERALS_ROOM_TTL_MS',24*hour,hosted?minute:1,hosted?24*hour:7*24*hour,hosted);
  const capabilityTtl=bounded(env,'GENERALS_CAPABILITY_TTL_MS',8*hour,hosted?minute:1,hosted?24*hour:7*24*hour,hosted);
  const mapSizes=['miniature','tiny','small','medium','large'];
  const mapMax=env.GENERALS_MAX_MAP_SIZE||(hosted?'tiny':'large');
  if(!mapSizes.includes(mapMax)||(hosted&&mapSizes.indexOf(mapMax)>2))throw Error('policy-invalid');
  return {
    hosted,origin,mapSizes,mapMax,roomTtl,capabilityTtl,
    setupExpiry:env.GENERALS_SETUP_EXPIRES_AT_MS===undefined?null:Number(env.GENERALS_SETUP_EXPIRES_AT_MS),
    pendingTtl:bounded(env,'GENERALS_PENDING_TTL_MS',2*minute,hosted?30_000:1,5*minute,hosted),
    roomLimit:bounded(env,'GENERALS_MAX_ROOMS',hosted?6:16,1,hosted?12:64,hosted),
    createRate:bounded(env,'GENERALS_CREATES_PER_MINUTE',hosted?6:24,1,hosted?12:120,hosted),
    adminRate:bounded(env,'GENERALS_ADMIN_PER_MINUTE',hosted?12:30,1,hosted?30:120,hosted),
    actionRate:bounded(env,'GENERALS_ACTIONS_PER_MINUTE',120,1,hosted?120:1000,hosted),
    eventLimit:bounded(env,'GENERALS_MAX_EVENTS',hosted?180:500,1,hosted?200:500,hosted),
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
  return policy.mapSizes.includes(size)&&policy.mapSizes.indexOf(size)<=policy.mapSizes.indexOf(policy.mapMax);
}
export function utf8Length(text){return new TextEncoder().encode(text).byteLength}
