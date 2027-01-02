// Slow local-only proof: same persistent signed custom-host room crosses old
// limit, keeps exact event history, safely consumes longer bounded budget.
// Set GENERALS_LONG_MATCH=1; no external network or production mutations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Miniflare,createFetchMock} from 'miniflare';
import {createMatch,RULES_HASH} from '../headless/generated.mjs';
import {decodeDomainRecord} from './domain-storage-codec.mjs';
import {decodeWireFrame} from './wire-frame.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const origin='https://generals.danielmoniz.com',issuer='https://test.cloudflareaccess.com';
const email='owner@example.invalid',aud='b'.repeat(64),seed=42;
const options={map_size:'large',location:'black_forest',factions:['mongols','romans'],fire:true,fog_of_war:true,city_based_supply:true,advanced_victory:true};
const runtimeOptions={recordTrace:false,compactTurns:true};
const sha=s=>createHash('sha256').update(s).digest('hex');
const bytes=s=>Buffer.byteLength(s);
const stats=array=>{const a=array.slice().sort((x,y)=>x-y);return {n:a.length,p50:+a[Math.floor((a.length-1)*.5)].toFixed(2),p95:+a[Math.floor((a.length-1)*.95)].toFixed(2),max:+a.at(-1).toFixed(2)}};
async function files(dir){return (await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]))).flat()}

test('signed owner-only Large room resumes from 180 to 500 with full journal and bounded recovery', {skip:process.env.GENERALS_LONG_MATCH!=='1',timeout:600000},async()=>{
  const persist=await mkdtemp(join(tmpdir(),'generals-long-match-'));
  const secret=randomBytes(32).toString('hex'),tokens=[0,1].map(()=>randomBytes(32).toString('hex'));
  const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'long-test',alg:'RS256',use:'sig'};
  const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  async function jwt(){const input=enc({alg:'RS256',kid:jwk.kid})+'.'+enc({iss:issuer,aud:[aud],email,exp:Math.floor(Date.now()/1000)+900});return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(input))).toString('base64url')}
  const reference=createMatch(seed,options,runtimeOptions);
  const m={seq:0,turns:0,movePlans:0,clear:0,unitActions:0,maxFrame:0,hiddenChecks:0,cold:[],wake:[],snapshots:[],moves:[],ends:[]};
  let mf,mock,room,expiresAt,peers=[],frames,seq=0;
  const bindings=cap=>({GENERALS_HOSTED:'1',GENERALS_HOSTED_DOMAIN_CANARY:'1',GENERALS_HOSTED_CUSTOM_DOMAIN:'1',GENERALS_HOSTED_PERSISTENT_SETUP:'1',GENERALS_DOMAIN_CHECKPOINTS:'1',GENERALS_ALLOWED_ORIGIN:origin,GENERALS_ACCESS_ISSUER:issuer,GENERALS_ACCESS_AUD:aud,GENERALS_ACCESS_EMAILS:email,GENERALS_ACCESS_OWNER_EMAIL:email,GENERALS_SETUP_SECRET:secret,GENERALS_SETUP_EXPIRES_AT_MS:'1',GENERALS_MAX_ROOMS:'2',GENERALS_MAX_MAP_SIZE:'large',GENERALS_WIRE_PACKING:'1',GENERALS_MAX_EVENTS:String(cap),GENERALS_MAX_FRAME_BYTES:'262144',GENERALS_ROOM_TTL_MS:'3600000',GENERALS_CAPABILITY_TTL_MS:'3600000'});
  async function boot(cap){
    mock=createFetchMock();mock.disableNetConnect();mock.get(issuer).intercept({path:'/cdn-cgi/access/certs',method:'GET'}).reply(200,JSON.stringify({keys:[jwk]}),{headers:{'Content-Type':'application/json'}}).persist();
    mf=new Miniflare({modules:true,modulesRoot:resolve(here,'../..'),scriptPath:resolve(here,'hosted-worker.mjs'),compatibilityDate:'2026-01-01',compatibilityFlags:['web_socket_auto_reply_to_close'],durableObjects:{GENERALS_ROOMS_DO:{className:'GeneralsRoom',useSQLite:true}},durableObjectsPersist:persist,bindings:bindings(cap),fetchMock:mock});
    await mf.ready;
  }
  async function open(){
    const start=performance.now();
    for(const side of [0,1]){
      const headers={'Cf-Access-Jwt-Assertion':await jwt(),Origin:origin,Upgrade:'websocket','Sec-WebSocket-Protocol':'generals.v1, token.'+tokens[side]};
      const res=await mf.dispatchFetch(origin+'/room/'+room,{headers});assert.equal(res.status,101);
      const ws=res.webSocket,q=[],wait=[];ws.addEventListener('message',e=>{m.maxFrame=Math.max(m.maxFrame,bytes(e.data));assert(bytes(e.data)<=262144);const x=decodeWireFrame(JSON.parse(e.data));wait.length?wait.shift()(x):q.push(x)});ws.accept();
      const recv=()=>q.length?Promise.resolve(q.shift()):new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('wire timeout')),60000);wait.push(x=>{clearTimeout(timer);resolve(x)})});
      peers.push({ws,recv,headers});
    }
    frames=await Promise.all(peers.map(p=>p.recv()));m.cold.push({seq,ms:+(performance.now()-start).toFixed(2)});check(true);
  }
  function check(full=false){for(const side of [0,1]){
    const f=frames[side],v=f.view;assert.equal(f.seq,seq);assert.equal(v.side,side);assert.deepEqual(v,reference.observe(side,full));
    assert(v.own.every(u=>u.side===side));assert(v.enemies.every(u=>u.side!==side&&v.terrain[u.at.x][u.at.y].visible));
    for(const t of v.terrain.flat())if(!t.visible)for(const k of ['owner','fire','pillaged','ruined','burned','sacked','population','supply'])assert(!Object.hasOwn(t,k));
    if(v.turn!==side){assert.deepEqual(v.actions,[]);assert.equal(v.planning,null)}
    if(v.planning)assert(v.planning.enemies.every(u=>v.terrain[u.at.x][u.at.y].visible));
    if(full)m.hiddenChecks+=reference.snapshot().units.filter(u=>u.side!==side&&!v.terrain[u.at.x][u.at.y].visible).length;
  }}
  async function close(){if(!mf)return;for(const p of peers)try{p.ws.close()}catch{};peers=[];await mf.dispose();mf=null;await mock.close()}
  async function inspect(mutate){
    for(const path of await files(persist))if(path.endsWith('.sqlite')){
      const db=new DatabaseSync(path);try{
        if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='metadata'").get())continue;
        const meta=db.prepare('SELECT * FROM metadata WHERE room_name=?').get(room);if(!meta)continue;
        if(mutate==='expired'){db.prepare('UPDATE metadata SET expires_at=?').run(Date.now()-1);return}
        assert.equal(meta.expires_at,expiresAt);assert.equal(meta.rules_hash,RULES_HASH);
        const journal=db.prepare('SELECT seq,side,command FROM events ORDER BY seq').all();assert.equal(journal.length,seq);
        assert.deepEqual(journal.map((r,i)=>{assert.equal(r.seq,i+1);return {side:r.side,command:JSON.parse(r.command)}}),reference.log);
        const caps=db.prepare('SELECT expires_at FROM members ORDER BY side').all();assert(caps.every(c=>c.expires_at<=expiresAt&&c.expires_at>expiresAt-100));
        const cp=db.prepare('SELECT * FROM state_checkpoints').all(),compact=db.prepare('SELECT * FROM turn_checkpoints ORDER BY through_seq').all();
        const cpBytes=cp.reduce((n,c)=>n+bytes(c.record),0),compactBytes=compact.reduce((n,c)=>n+bytes(c.record),0),eventBytes=journal.reduce((n,c)=>n+bytes(c.command),0);
        assert(cp.length<=1&&cpBytes<=786432&&compactBytes<=2097152&&eventBytes<=seq*4096);
        const state=cp.length?decodeDomainRecord(cp[0].record,cp[0].version):null;
        const info={seq,events:journal.length,eventBytes,cpBytes,compactBytes,turnActionsBytes:state?bytes(JSON.stringify(state.game.turn_actions??null)):null,battleReportsBytes:state?bytes(JSON.stringify(state.game.battle_reports??null)):null,throughSeq:cp[0]?.through_seq??0,dbBytes:db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size};m.snapshots.push(info);
        if(mutate==='domain'){assert.equal(cp.length,1);db.prepare('UPDATE state_checkpoints SET prefix_digest=?').run('corrupt-local-test');}
        if(mutate==='compact'){assert(compact.length);db.prepare('UPDATE turn_checkpoints SET record=? WHERE through_seq=?').run('{}',compact[0].through_seq);}
        // This local fixture simulates a minute elapsing between batches. No
        // production clock bypass; policy remains 120 actions per role/minute.
        db.prepare('UPDATE rate_limit SET window_start=? WHERE bucket LIKE ?').run(Date.now()-60001,'action-%');
        return info;
      }finally{db.close()}
    }throw Error('missing room database');
  }
  async function restart(cap,mutate){const prior=structuredClone(frames);await close();await inspect(mutate);await boot(cap);await open();assert.deepEqual(frames,prior);if(mutate){await close();const repaired=await inspect();assert.equal(repaired.cpBytes,0);await boot(cap);await open();assert.deepEqual(frames,prior)}}
  async function act(command){
    const side=frames[0].view.turn,start=performance.now(),requestId=String(seq+1);
    peers[side].ws.send(JSON.stringify({seq,command,requestId}));
    const response=await peers[side].recv();assert.equal(response.type,'state',JSON.stringify(response));assert.equal(response.requestId,requestId);const elapsed=performance.now()-start;delete response.requestId;
    const other=await peers[1-side].recv();assert(!('requestId' in other));frames=side===0?[response,other]:[other,response];reference.perform(side,command);seq++;m.seq=seq;
    if(command.kind==='endTurn'){m.turns++;m.ends.push(elapsed);check(true)}else{if(command.kind==='clearMove')m.clear++;else if(command.kind==='unitAction')m.unitActions++;else m.movePlans++;m.moves.push(elapsed);check()}
  }
  function nextCommand(){
    // Defensive play with deliberate distinct re-plans: target near own start
    // and avoid contact, keeping the game alive to reach the actual safety cap.
    // Every 15th accepted event is a true End Turn (not a mocked sequence).
    const v=frames[frames[0].view.turn].view;assert.equal(v.winner,null,'stress match ended too early');
    if(seq%15===14)return {kind:'endTurn'};
    for(const u of v.own){
      const commands=v.actions.filter(a=>a.kind==='move'&&a.unitId===u.id&&!(a.target.x===u.plannedTarget?.x&&a.target.y===u.plannedTarget?.y));
      if(!commands.length)continue;
      commands.sort((a,b)=>Math.abs(a.target.x-u.at.x)+Math.abs(a.target.y-u.at.y)-Math.abs(b.target.x-u.at.x)-Math.abs(b.target.y-u.at.y));
      if(seq%15===13&&u.plannedPath?.length&&v.actions.some(a=>a.kind==='clearMove'&&a.unitId===u.id))return {kind:'clearMove',unitId:u.id};
      return commands[seq%Math.min(3,commands.length)];
    }
    return {kind:'endTurn'};
  }
  async function rejected(command,error,submittedSeq=seq){const side=frames[0].view.turn;
    peers[side].ws.send(JSON.stringify({seq:submittedSeq,command}));assert.deepEqual(await peers[side].recv(),{type:'error',error});
  }
  async function getBoth(){for(const side of [0,1]){const r=await mf.dispatchFetch(origin+'/room/'+room,{headers:{'Cf-Access-Jwt-Assertion':await jwt(),Authorization:'Bearer '+tokens[side]}});assert.equal(r.status,200);assert.deepEqual(decodeWireFrame(await r.json()),frames[side])}}
  try{
    await boot(180);
    // Internal RPC sets deterministic fixture seed only in this local harness,
    // while all play and reads use the real signed hosted entry + role token.
    const ns=await mf.getDurableObjectNamespace('GENERALS_ROOMS_DO'),reg=ns.getByName('__generals_lobby_registry__'),now=Date.now();expiresAt=now+3600000;
    room=await reg.reserveRoom(2,now,expiresAt,now+120000);assert(room);
    const init=await ns.getByName(room).initializeRoom(seed,options,tokens.map(sha),room,expiresAt,now+120000);assert.equal(init.ok,true,init.error);assert(await reg.activateRoom(room,Date.now()));
    await open();assert.equal((await mf.dispatchFetch(origin+'/room/'+room,{headers:{Authorization:'Bearer '+tokens[0]}})).status,403);
    while(seq<180){await act(nextCommand());if(seq===90)await restart(180)}
    const before=structuredClone(frames);await rejected(nextCommand(),'prototype-event-limit');await getBoth();assert.deepEqual(frames,before);
    await restart(500);await rejected(nextCommand(),'stale-seq',179);await act(nextCommand());assert.equal(seq,181);
    await rejected(reference.log.at(-1).command,'stale-seq',180);await rejected({kind:'bad'},'invalid-action');await getBoth();
    while(seq<500){await act(nextCommand());
      if([240,390].includes(seq)){await mf.unsafeEvictDurableObject('','GeneralsRoom',{name:room,webSockets:'hibernate'});const start=performance.now();await act(nextCommand());m.wake.push({seq,ms:+(performance.now()-start).toFixed(2)});}
      if(seq===270)await restart(500,'domain');
      if(seq===360)await restart(500);
      if(seq===450)await restart(500,'compact');
      if(seq%60===0)console.log('LONG_PROGRESS '+JSON.stringify({seq,turns:m.turns,maxFrame:m.maxFrame}));
    }
    assert.equal(seq,500);await rejected({kind:'endTurn'},'prototype-event-limit');await getBoth();await restart(500);await getBoth();await rejected(nextCommand(),'prototype-event-limit');
    // A rollback to 180 retains the authoritative state, but cannot continue
    // a longer room. No schema conversion or journal pruning occurred.
    await restart(180);await getBoth();await rejected(nextCommand(),'prototype-event-limit');
    const completed=structuredClone(frames);await close();await inspect();await inspect('expired');await boot(500);
    const expired=await mf.dispatchFetch(origin+'/room/'+room,{headers:{'Cf-Access-Jwt-Assertion':await jwt(),Authorization:'Bearer '+tokens[0]}});assert.equal(expired.status,401);assert.equal(completed[0].seq,500);
    console.log('LONG_MATCH '+JSON.stringify({...m,moves:stats(m.moves),ends:stats(m.ends),policy:{prior:180,new:500,ttl:3600000},rulesHash:RULES_HASH}));
  }finally{await close();await rm(persist,{recursive:true,force:true})}
});
