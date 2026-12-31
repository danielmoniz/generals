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
const tokens=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const setupSecret=process.env.GENERALS_SETUP_SECRET||randomBytes(32).toString('hex');
if(!/^[a-f0-9]{64}$/.test(setupSecret))throw new Error('GENERALS_SETUP_SECRET must be 64 lowercase hexadecimal characters');
const persist=await mkdtemp(join(tmpdir(),'generals-browser-room-'));
const mf=new Miniflare({
  modules:true,modulesRoot:resolve(here,'../..'),
  scriptPath:join(here,'generals-worker.mjs'),compatibilityDate:'2026-01-01',
  host:'127.0.0.1',port,
  durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},
  durableObjectsPersist:persist,
  bindings:{GENERALS_ROOMS:JSON.stringify({local:{tokens,seed,options:{map_size:'tiny',fire,fog_of_war:true}}}),
    GENERALS_SETUP_SECRET:setupSecret,GENERALS_MAX_ROOMS:process.env.GENERALS_MAX_ROOMS||'16'}
});
try{
  const url=await mf.ready;
  // Machine-readable fixture descriptor consumed by local test only.
  console.log(JSON.stringify({url:url.href,tokens,...(!process.env.GENERALS_SETUP_SECRET?{setupSecret}:{})}));
  await new Promise(resolve=>{process.on('SIGTERM',resolve);process.on('SIGINT',resolve)});
}finally{
  await mf.dispose();await rm(persist,{recursive:true,force:true});
}
