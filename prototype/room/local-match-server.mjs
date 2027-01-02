// Local integration harness for real browsers. Ephemeral tokens and state only.
// No Cloudflare deployment, no user account, no public listener.
import {Miniflare} from 'miniflare';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const port=Number(process.env.PORT||5085);
const seed=Number(process.env.GENERALS_TEST_SEED||42);
const fire=process.env.GENERALS_TEST_FIRE!=='false';
const citySupply=process.env.GENERALS_TEST_CITY_SUPPLY==='true';
// Local-only fixture options for actual browser combat reports.
const factions=process.env.GENERALS_TEST_FACTIONS?JSON.parse(process.env.GENERALS_TEST_FACTIONS):undefined;
const location=process.env.GENERALS_TEST_LOCATION;
const tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const setupSecret=process.env.GENERALS_SETUP_SECRET||randomBytes(32).toString('hex');
const setupExpiresAt=Number(process.env.GENERALS_SETUP_EXPIRES_AT_MS||Date.now()+8*60*60*1000);
if(!/^[a-f0-9]{64}$/.test(setupSecret))throw new Error('GENERALS_SETUP_SECRET must be 64 lowercase hexadecimal characters');
if(!Number.isSafeInteger(setupExpiresAt)||setupExpiresAt<=Date.now())throw Error('setup key expiry must be a future epoch-millisecond value');
const policyKeys=['GENERALS_MAX_MAP_SIZE','GENERALS_MAX_EVENTS','GENERALS_MAX_FRAME_BYTES','GENERALS_MAX_SOCKETS_PER_ROLE','GENERALS_MAX_ROOMS','GENERALS_ROOM_TTL_MS','GENERALS_CAPABILITY_TTL_MS','GENERALS_PENDING_TTL_MS','GENERALS_CREATES_PER_MINUTE','GENERALS_ADMIN_PER_MINUTE','GENERALS_ACTIONS_PER_MINUTE','GENERALS_COMPACT_TURNS','GENERALS_WIRE_PACKING'];
const configuredPolicy=Object.fromEntries(policyKeys.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
const persist=await mkdtemp(join(tmpdir(),'generals-browser-room-'));
const mf=new Miniflare({
  modules:true,modulesRoot:resolve(here,'../..'),
  scriptPath:join(here,'generals-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],
  host:'127.0.0.1',port,
  durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
  durableObjectsPersist:persist,
  bindings:{GENERALS_ROOMS:JSON.stringify({local:{tokens,seed,options:{map_size:'tiny',fire,city_based_supply:citySupply,fog_of_war:process.env.GENERALS_TEST_FOG!=='false',...(factions?{factions}:{}),...(location?{location}:{})}}}),
    GENERALS_SETUP_SECRET:setupSecret,GENERALS_SETUP_EXPIRES_AT_MS:String(setupExpiresAt),GENERALS_MAX_ROOMS:process.env.GENERALS_MAX_ROOMS||'16',...configuredPolicy}
});
try{
  const url=await mf.ready;
  // Machine-readable fixture descriptor consumed by local test only.
  console.log(JSON.stringify({url:url.href,tokens,...(!process.env.GENERALS_SETUP_SECRET?{setupSecret}:{})}));
  await new Promise(resolve=>{process.on('SIGTERM',resolve);process.on('SIGINT',resolve)});
}finally{
  await mf.dispose();await rm(persist,{recursive:true,force:true});
}
