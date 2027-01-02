import { DurableObject } from 'cloudflare:workers';
import { createMatch, RULES_HASH } from '../headless/generated.mjs';
import { ensureReplaySchema, replayOptions, loadPersistedRuntime, persistAccepted } from './replay-state.mjs';
import { packWireFrame } from './wire-frame.mjs';
import { playerPage } from './player-page.mjs';
import { renderedPage, renderedClient, visualAssets } from './visual-assets.mjs';
import {loadPolicy,clock,originAllowed,mapAllowed,utf8Length,tokenPattern} from './security-policy.mjs';

// Dynamic rooms are a local/private setup prototype. Only the Worker can invoke
// setup/registry RPCs; those methods are never exposed as public routes.
const reply=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
const roomName=request=>new URL(request.url).pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})$/)?.[1];
const dynamicRoomName=room=>typeof room==='string'&&/^r_[a-f0-9]{32}$/.test(room);
const registryName='__generals_lobby_registry__';
const maxCreateBytes=4096;
function roomConfig(request,env) {
  const rooms=JSON.parse(env.GENERALS_ROOMS||'{}');
  const room=roomName(request);
  return room && Object.hasOwn(rooms,room)?rooms[room]:null;
}
function bytesToHex(bytes) {
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
function randomHex(length) {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(length)));
}
async function tokenHash(token) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))));
}
function sameToken(a,b) {
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let diff=0;
  for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
function bearerToken(request) {
  return request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]||null;
}
function requestToken(request) {
  const protocols=(request.headers.get('Sec-WebSocket-Protocol')||'').split(',').map(p=>p.trim());
  const candidates=protocols.filter(p=>p.startsWith('token.'));
  const bearer=bearerToken(request);
  const protocolToken=protocols.includes('generals.v1')&&candidates.length===1?candidates[0].slice(6):null;
  if(candidates.length&&(request.headers.has('Authorization')||
     request.headers.get('Upgrade')?.toLowerCase()!=='websocket'||
     !protocolToken||!tokenPattern.test(protocolToken)))return null;
  if(request.headers.has('Authorization')&&!bearer)return null;
  const token=bearer||protocolToken;
  return token?{token,protocol:protocolToken?'generals.v1':null}:null;
}
function fixtureAuth(request,env,credential=requestToken(request)) {
  if(env.GENERALS_HOSTED==='1')return null;
  const config=roomConfig(request,env);
  if(!config||!credential)return null;
  const side=config.tokens.findIndex(t=>sameToken(t,credential.token));
  return side===0||side===1?{side,config,protocol:credential.protocol,fixture:true}:null;
}
function registry(env) {
  return env.GENERALS_ROOMS_DO.getByName(registryName);
}
async function readCreateBody(request) {
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))throw new Error('unsupported-media-type');
  if(Number(request.headers.get('Content-Length'))>maxCreateBytes)throw new Error('body-too-large');
  if(!request.body)throw new Error('invalid-request');
  const reader=request.body.getReader();
  const chunks=[];
  let length=0;
  for(;;) {
    const {done,value}=await reader.read();
    if(done)break;
    length+=value.byteLength;
    if(length>maxCreateBytes){
      await reader.cancel();
      throw new Error('body-too-large');
    }
    chunks.push(value);
  }
  const bytes=new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let value;
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{throw new Error('invalid-request')}
  if(!value||Array.isArray(value)||typeof value!=='object'||
    Object.keys(value).join(',')!=='options'||!value.options||Array.isArray(value.options)||
    typeof value.options!=='object')throw new Error('invalid-request');
  return value.options;
}
function setupAuth(request,env,policy) {
  if(!tokenPattern.test(env.GENERALS_SETUP_SECRET||'')||
    !sameToken(bearerToken(request),env.GENERALS_SETUP_SECRET))return 'unauthorized';
  if(policy.setupExpiry!==null&&(!Number.isSafeInteger(policy.setupExpiry)||policy.setupExpiry<=clock(env)))return 'setup-expired';
  return null;
}
async function removeRoom(env,room) {
  const reg=registry(env);
  if(!await reg.beginDelete(room))return false;
  await env.GENERALS_ROOMS_DO.getByName(room).deleteRoom();
  await reg.finishDelete(room);
  return true;
}
async function cleanupRooms(env,now) {
  const reg=registry(env);
  const rooms=await reg.expiredRooms(now);
  let removed=0,failed=0;
  for(const room of rooms){
    try{if(await removeRoom(env,room))removed++}
    catch{failed++}
  }
  return {removed,failed};
}
async function createRoom(request,env,policy) {
  if(request.method!=='POST')return reply({error:'method'},405);
  const denied=setupAuth(request,env,policy);
  if(denied)return reply({error:denied},401);
  const reg=registry(env);
  if(!await reg.takeRate('create',policy.createRate,clock(env)))return reply({error:'rate-limit'},429);
  let options;
  try{options=await readCreateBody(request)}catch(error){
    const status=error.message==='body-too-large'?413:error.message==='unsupported-media-type'?415:400;
    return reply({error:status===400?'invalid-request':error.message},status);
  }
  // The existing engine remains the validation authority; the transport
  // imposes additional bounds to protect private-host resource budgets.
  if(!mapAllowed(options,policy)||(Object.hasOwn(options,'location')&&!['black_forest','test'].includes(options.location)))return reply({error:'invalid-options'},400);
  const now=clock(env), expiresAt=now+policy.roomTtl;
  if(policy.domainCanary&&policy.setupExpiry!==null&&policy.setupExpiry>now+2*60*60*1000)return reply({error:'policy-invalid'},503);
  const pendingUntil=Math.min(expiresAt,now+policy.pendingTtl);
  await cleanupRooms(env,now);
  const room=await reg.reserveRoom(policy.roomLimit,now,expiresAt,pendingUntil);
  if(!room)return reply({error:'room-limit'},429);
  try{
    const seed=crypto.getRandomValues(new Uint32Array(1))[0];
    const tokens=[randomHex(32),randomHex(32)];
    const hashes=await Promise.all(tokens.map(tokenHash));
    const initialized=await env.GENERALS_ROOMS_DO.getByName(room).initializeRoom(seed,options,hashes,room,expiresAt,pendingUntil);
    if(!initialized.ok){
      await removeRoom(env,room);
      return reply({error:initialized.error},initialized.error==='invalid-options'?400:422);
    }
    if(!await reg.activateRoom(room,clock(env))){
      await removeRoom(env,room);
      return reply({error:'room-unavailable'},503);
    }
    // Only the authorized creator receives raw invitation tokens, once.
    return reply({room,tokens},201);
  }catch{
    await removeRoom(env,room).catch(()=>{});
    return reply({error:'room-unavailable'},503);
  }
}
async function adminRoom(request,env,policy,pathname) {
  const cleanup=pathname==='/rooms/cleanup';
  const remove=pathname.match(/^\/rooms\/(r_[a-f0-9]{32})$/);
  const role=pathname.match(/^\/rooms\/(r_[a-f0-9]{32})\/roles\/([01])\/(rotate|revoke)$/);
  if(!cleanup&&!remove&&!role)return reply({error:'not-found'},404);
  if(request.method!==(remove?'DELETE':'POST'))return reply({error:'method'},405);
  const denied=setupAuth(request,env,policy);
  if(denied)return reply({error:denied},401);
  const reg=registry(env),now=clock(env);
  if(!await reg.takeRate('admin',policy.adminRate,now))return reply({error:'rate-limit'},429);
  if(cleanup)return reply(await cleanupRooms(env,now));
  const room=(remove||role)[1];
  if(remove)return await removeRoom(env,room)?reply({room,deleted:true}):reply({error:'not-found'},404);
  if(!await reg.roomExists(room,now))return reply({error:'not-found'},404);
  const side=Number(role[2]),stub=env.GENERALS_ROOMS_DO.getByName(room);
  if(role[3]==='revoke'){
    const result=await stub.revokeRole(side);
    return result?reply({room,side,revoked:true}):reply({error:'not-found'},404);
  }
  const token=randomHex(32);
  const expiresAt=await stub.rotateRole(side,await tokenHash(token));
  return expiresAt===null?reply({error:'not-found'},404):reply({room,side,token,expiresAt});
}
export class GeneralsRoom extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.policy=loadPolicy(env);
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY, seed INTEGER NOT NULL, options TEXT NOT NULL, rules_hash TEXT NOT NULL, room_name TEXT, expires_at INTEGER NOT NULL DEFAULT 0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, side INTEGER NOT NULL, command TEXT NOT NULL)');
    ensureReplaySchema(this.sql,this.env);
    this.sql.exec('CREATE TABLE IF NOT EXISTS members (side INTEGER PRIMARY KEY CHECK(side IN (0,1)), token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS room_registry (room TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL DEFAULT 0, pending_until INTEGER NOT NULL DEFAULT 0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS room_tombstone (id INTEGER PRIMARY KEY CHECK(id=1))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS rate_limit (bucket TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)');
    // Old local-only memberships have no expiry and fail closed. Existing
    // fixtures still load their original seed/options and are not dynamic.
    for(const [table,column,definition] of [
      ['metadata','room_name','TEXT'],['metadata','expires_at','INTEGER NOT NULL DEFAULT 0'],
      ['members','expires_at','INTEGER NOT NULL DEFAULT 0'],['members','generation','INTEGER NOT NULL DEFAULT 0'],['members','revoked','INTEGER NOT NULL DEFAULT 0'],
      ['room_registry','created_at','INTEGER NOT NULL DEFAULT 0'],['room_registry','expires_at','INTEGER NOT NULL DEFAULT 0'],['room_registry','pending_until','INTEGER NOT NULL DEFAULT 0']
    ]){
      if(!this.sql.exec('PRAGMA table_info('+table+')').toArray().some(c=>c.name===column))
        this.sql.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);
    }
  }
  now(){return this.testNow??clock(this.env)}
  // Internal RPC for Miniflare only. No HTTP route; hosted mode cannot set it.
  setLocalTestClock(now){
    if(this.policy.hosted||this.env.GENERALS_TEST_NOW_MS===undefined||!Number.isSafeInteger(now)||now<this.now())throw Error('test-clock-disabled');
    this.testNow=now;
    this.closeUnauthorizedSockets();
  }
  async runLocalExpiryAlarmForTest(){
    if(this.policy.hosted||this.env.GENERALS_TEST_NOW_MS===undefined)throw Error('test-clock-disabled');
    await this.alarm();
  }
  takeRate(bucket,limit,now) {
    // Fixed windows persisted across hibernation/restart. No await between
    // checking the bucket and incrementing it; a clock rollback cannot refill.
    const previous=this.sql.exec('SELECT window_start,count FROM rate_limit WHERE bucket=?',bucket).toArray()[0];
    if(!previous||now>=previous.window_start+60_000){
      this.sql.exec('INSERT INTO rate_limit VALUES (?, ?, 1) ON CONFLICT(bucket) DO UPDATE SET window_start=excluded.window_start,count=1',bucket,now);
      return true;
    }
    if(previous.count>=limit)return false;
    this.sql.exec('UPDATE rate_limit SET count=count+1 WHERE bucket=?',bucket);
    return true;
  }
  reserveRoom(cap,now,expiresAt,pendingUntil) {
    const count=this.sql.exec('SELECT COUNT(*) AS count FROM room_registry').one().count;
    if(count>=cap)return null;
    const room='r_'+randomHex(16);
    this.sql.exec('INSERT INTO room_registry(room,created_at,expires_at,pending_until) VALUES (?, ?, ?, ?)',room,now,expiresAt,pendingUntil);
    return room;
  }
  activateRoom(room,now) {
    this.sql.exec('UPDATE room_registry SET active=1 WHERE room=? AND active=0 AND expires_at>? AND pending_until>?',room,now,now);
    return this.roomExists(room,now);
  }
  expiredRooms(now) {
    return this.sql.exec('SELECT room FROM room_registry WHERE active=2 OR expires_at<=? OR (active=0 AND pending_until<=?)',now,now).toArray().map(row=>row.room);
  }
  beginDelete(room) {
    if(!this.sql.exec('SELECT room FROM room_registry WHERE room=?',room).toArray().length)return false;
    this.sql.exec('UPDATE room_registry SET active=2 WHERE room=?',room);
    return true;
  }
  finishDelete(room) {
    this.sql.exec('DELETE FROM room_registry WHERE room=? AND active=2',room);
  }
  roomExists(room,now) {
    return this.sql.exec('SELECT room FROM room_registry WHERE room=? AND active=1 AND expires_at>?',room,now).toArray().length===1;
  }
  roomMetadata(){
    return this.sql.exec('SELECT room_name,expires_at FROM metadata WHERE id=1').toArray()[0];
  }
  dynamicActive(){
    const meta=this.roomMetadata();
    return meta&&dynamicRoomName(meta.room_name)&&meta.expires_at>this.now();
  }
  async initializeRoom(seed,options,hashes,room,expiresAt,pendingUntil) {
    if(this.sql.exec('SELECT id FROM metadata').toArray().length||this.sql.exec('SELECT id FROM room_tombstone').toArray().length)return {ok:false,error:'room-unavailable'};
    if(!dynamicRoomName(room)||expiresAt<=this.now()||pendingUntil<=this.now()||
      !Array.isArray(hashes)||hashes.length!==2||hashes[0]===hashes[1]||
      !hashes.every(h=>tokenPattern.test(h)))return {ok:false,error:'room-unavailable'};
    if(!mapAllowed(options,this.policy))return {ok:false,error:'invalid-options'};
    let runtime;
    try{
      // Original shared engine validates all game options and creates the match.
      runtime=createMatch(seed,options,replayOptions(this.env));
      for(const side of [0,1])this.serializeFrame({type:'state',seq:0,view:runtime.observe(side)});
    }catch(error){
      const invalid=/^(invalid-options$|invalid-option:|invalid-map-size$|invalid-factions$|invalid-location$|unsupported-option:|siege-disabled$|render_possible_moves-required$)/.test(error.message);
      return {ok:false,error:invalid?'invalid-options':error.message==='frame-limit'?'frame-limit':'room-unavailable'};
    }
    if(pendingUntil<=this.now())return {ok:false,error:'room-unavailable'};
    const capabilityExpires=Math.min(expiresAt,this.now()+this.policy.capabilityTtl);
    this.ctx.storage.transactionSync(()=>{
      this.sql.exec('INSERT INTO metadata(id,seed,options,rules_hash,room_name,expires_at) VALUES (1, ?, ?, ?, ?, ?)',seed,JSON.stringify(options),RULES_HASH,room,expiresAt);
      this.sql.exec('INSERT INTO members(side,token_hash,expires_at) VALUES (0, ?, ?), (1, ?, ?)',hashes[0],capabilityExpires,hashes[1],capabilityExpires);
      // Existing rooms never acquire this marker on construction or loading.
      if(this.policy.domainCanary){
        this.sql.exec('CREATE TABLE IF NOT EXISTS domain_checkpoint_room (id INTEGER PRIMARY KEY CHECK(id=1), rules_hash TEXT NOT NULL, room_name TEXT NOT NULL)');
        this.sql.exec('INSERT INTO domain_checkpoint_room VALUES (1, ?, ?)',RULES_HASH,room);
        ensureReplaySchema(this.sql,this.env,true);
      }
    });
    this.cached={runtime,seq:0,views:new Map()};
    await this.scheduleExpiry();
    return {ok:true};
  }
  async rotateRole(side,hash){
    if(![0,1].includes(side)||!tokenPattern.test(hash)||!this.dynamicActive())return null;
    const expiresAt=Math.min(this.roomMetadata().expires_at,this.now()+this.policy.capabilityTtl);
    this.sql.exec('UPDATE members SET token_hash=?,expires_at=?,generation=generation+1,revoked=0 WHERE side=?',hash,expiresAt,side);
    this.closeUnauthorizedSockets();
    await this.scheduleExpiry();
    return expiresAt;
  }
  async revokeRole(side){
    if(![0,1].includes(side)||!this.dynamicActive())return false;
    this.sql.exec('UPDATE members SET generation=generation+1,revoked=1 WHERE side=?',side);
    this.closeUnauthorizedSockets();
    await this.scheduleExpiry();
    return true;
  }
  async deleteRoom(){
    // Tombstone prevents late initialize calls from resurrecting a reservation
    // that expired or was deleted while creation was in flight.
    this.ctx.storage.transactionSync(()=>{
      this.sql.exec('INSERT OR IGNORE INTO room_tombstone VALUES (1)');
      for(const table of ['events','members','metadata','rate_limit'])this.sql.exec('DELETE FROM '+table);
      // Derived checkpoint storage exists only after the replay optimization
      // is integrated; delete it too without removing the resurrection guard.
      if(this.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='turn_checkpoints'").toArray().length)
        this.sql.exec('DELETE FROM turn_checkpoints');
      if(this.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='state_checkpoints'").toArray().length)
        this.sql.exec('DELETE FROM state_checkpoints');
      if(this.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='domain_checkpoint_room'").toArray().length)
        this.sql.exec('DELETE FROM domain_checkpoint_room');
    });
    this.cached=null;
    for(const peer of this.ctx.getWebSockets())this.closeSocket(peer,'room-expired-or-deleted');
    await this.ctx.storage.deleteAlarm();
  }
  closeSocket(ws,reason){
    // Explicit terminal protocol error supports clients even if an
    // intermediary fails to deliver the WebSocket Close handshake.
    try{if(ws.readyState===1)ws.send(JSON.stringify({type:'error',error:reason}))}catch{}
    try{ws.close(1008,reason)}catch{}
  }
  attachmentAllowed(attachment){
    if(!attachment||![0,1].includes(attachment.side))return false;
    if(attachment.fixture)return !this.policy.hosted;
    if(!this.dynamicActive())return false;
    const member=this.sql.exec('SELECT generation,expires_at,revoked FROM members WHERE side=?',attachment.side).toArray()[0];
    return !!member&&!member.revoked&&member.expires_at>this.now()&&member.generation===attachment.generation;
  }
  socketDeniedReason(attachment){
    return attachment&&!attachment.fixture&&!this.dynamicActive()?'room-expired-or-deleted':'credential-expired-or-revoked';
  }
  closeUnauthorizedSockets(){
    for(const peer of this.ctx.getWebSockets()){
      const attachment=peer.deserializeAttachment();
      if(!this.attachmentAllowed(attachment))this.closeSocket(peer,this.socketDeniedReason(attachment));
    }
  }
  async scheduleExpiry(){
    // A local frozen clock is only a test harness, not a real alarm timeline.
    if(!this.policy.hosted&&this.env.GENERALS_TEST_NOW_MS!==undefined)return;
    const meta=this.roomMetadata();
    if(!meta||!dynamicRoomName(meta.room_name))return;
    const now=this.now();
    this.closeUnauthorizedSockets();
    if(meta.expires_at<=now){await this.ctx.storage.setAlarm(now+1);return;}
    const next=[meta.expires_at,...this.sql.exec('SELECT expires_at FROM members WHERE revoked=0 AND expires_at>?',now).toArray().map(row=>row.expires_at)]
      .filter(value=>value>now).sort((a,b)=>a-b)[0];
    if(next!==undefined)await this.ctx.storage.setAlarm(next);
  }
  async alarm(){
    this.closeUnauthorizedSockets();
    const meta=this.roomMetadata();
    if(meta&&dynamicRoomName(meta.room_name)&&meta.expires_at<=this.now()){
      const reg=registry(this.env);
      await reg.beginDelete(meta.room_name);
      await this.deleteRoom();
      await reg.finishDelete(meta.room_name);
    }else await this.scheduleExpiry();
  }
  async authenticate(request) {
    const credential=requestToken(request);
    if(!credential)return null;
    // Fixtures are deliberately separate from created rooms and never hosted.
    if(roomConfig(request,this.env))return fixtureAuth(request,this.env,credential);
    if(!dynamicRoomName(roomName(request)))return null;
    const hash=await tokenHash(credential.token);
    if(!this.dynamicActive())return null;
    const members=this.sql.exec('SELECT side,token_hash,expires_at,revoked,generation FROM members').toArray();
    const member=members.find(m=>sameToken(m.token_hash,hash)&&!m.revoked&&m.expires_at>this.now());
    return member?{side:member.side,generation:member.generation,protocol:credential.protocol}:null;
  }
  hostedCheckpointRoom(){
    if(!this.policy.domainCanary)return false;
    if(this.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('domain_checkpoint_room','state_checkpoints')").toArray().length!==2)return false;
    const marker=this.sql.exec('SELECT rules_hash,room_name FROM domain_checkpoint_room WHERE id=1').toArray()[0];
    const meta=this.roomMetadata();
    return Boolean(marker&&meta&&marker.rules_hash===RULES_HASH&&marker.room_name===meta.room_name&&dynamicRoomName(meta.room_name));
  }
  match(config) {
    if(this.cached) return this.cached;
    if(config) this.sql.exec('INSERT OR IGNORE INTO metadata(id,seed,options,rules_hash) VALUES (1, ?, ?, ?)',config.seed,JSON.stringify(config.options||{}),RULES_HASH);
    const {seed,options,rules_hash}=this.sql.exec('SELECT seed,options,rules_hash FROM metadata WHERE id=1').one();
    if(rules_hash!==RULES_HASH)throw new Error('rules-version-mismatch');
    this.cached=loadPersistedRuntime(this.ctx,this.sql,this.env,seed,JSON.parse(options),this.hostedCheckpointRoom());
    return this.cached;
  }
  frame(side) {
    const {runtime,seq,views}=this.match();
    if(!views.has(side))views.set(side,runtime.observe(side));
    return {type:'state',seq,view:views.get(side)};
  }
  serializeFrame(frame){
    const view=frame.view,large=view?.size?.width*view?.size?.height===920;
    const text=JSON.stringify(this.policy.wirePacking&&large?packWireFrame(frame):frame);
    if(utf8Length(text)>this.policy.frameLimit)throw Error('frame-limit');
    return text;
  }
  async fetch(request) {
    if(!originAllowed(request,this.policy))return reply({error:'origin-denied'},403);
    const auth=await this.authenticate(request);
    if(!auth||!this.attachmentAllowed(auth)) return reply({error:'unauthorized'},401);
    if(request.method!=='GET') return reply({error:'method'},405);
    let frame;
    try{
      this.match(auth.config);
      frame=this.serializeFrame(this.frame(auth.side));
    }catch(error){return reply({error:['rules-version-mismatch','frame-limit'].includes(error.message)?error.message:'room-unavailable'},409)}
    if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')
      return new Response(frame,{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
    this.closeUnauthorizedSockets();
    const existing=this.ctx.getWebSockets().filter(peer=>peer.readyState===1&&peer.deserializeAttachment()?.side===auth.side&&this.attachmentAllowed(peer.deserializeAttachment())).length;
    if(existing>=this.policy.socketsPerRole)return reply({error:'connection-limit'},429);
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({side:auth.side,fixture:!!auth.fixture,generation:auth.generation??0});
    server.send(frame);
    const headers=auth.protocol?{'Sec-WebSocket-Protocol':auth.protocol}:{};
    return new Response(null,{status:101,webSocket:client,headers});
  }
  webSocketMessage(ws,message) {
    const attachment=ws.deserializeAttachment();
    if(!this.attachmentAllowed(attachment)){this.closeSocket(ws,this.socketDeniedReason(attachment));return;}
    const {side}=attachment;
    let requestId;
    const reject=error=>ws.send(JSON.stringify({type:'error',error,...requestId!==undefined?{requestId}:{}}));
    if(!this.takeRate('action-'+side,attachment.fixture?1000:this.policy.actionRate,this.now()))return reject('rate-limit');
    if(typeof message!=='string'||message.length>4096||utf8Length(message)>4096) return reject('malformed');
    let input;
    try{input=JSON.parse(message)}catch{return reject('malformed')}
    if(input&&typeof input==='object'&&Object.hasOwn(input,'requestId')){
      if(typeof input.requestId!=='string'||!/^\d{1,15}$/.test(input.requestId))return reject('invalid-command');
      requestId=input.requestId;
    }
    if(!input||Array.isArray(input)||typeof input!=='object'||
       Object.keys(input).sort().join(',')!==(requestId===undefined?'command,seq':'command,requestId,seq')||
       !Number.isSafeInteger(input.seq)||!input.command||typeof input.command!=='object') return reject('invalid-command');
    let match;
    try{
      match=this.match();
      if(input.seq!==match.seq){
        if(requestId!==undefined)ws.send(this.serializeFrame(this.frame(side)));
        return reject('stale-seq');
      }
      if(match.seq>=this.policy.eventLimit)return reject('prototype-event-limit');
      // Only actual existing game rules and player's exposed legal actions are accepted.
      match.runtime.perform(side,input.command);
      const seq=match.seq+1;
      match.seq=seq;
      match.views.clear();
      // Reject an oversized outcome before persistence; replay restores the
      // prior state if the speculative rules mutation cannot be committed.
      for(const role of [0,1]){const frame=this.frame(role);
        this.serializeFrame(role===side&&requestId!==undefined?{...frame,requestId}:frame);}
      // No await between decision, persistence and broadcast.
      persistAccepted(this.ctx,this.sql,this.env,match,side,input.command,this.hostedCheckpointRoom());
    }catch(error){
      // Discard the speculative in-memory runtime on failure. Persisted event
      // history is authoritative and is replayed on the next request.
      this.cached=null;
      const safe=['wrong-turn','game-over','invalid-action','invalid-side','frame-limit'];
      return reject(safe.includes(error.message)?error.message:'action-failed');
    }
    for(const peer of this.ctx.getWebSockets()){
      const permission=peer.deserializeAttachment();
      if(!this.attachmentAllowed(permission)){this.closeSocket(peer,this.socketDeniedReason(permission));continue;}
      try{const frame=this.frame(permission.side);
        peer.send(this.serializeFrame(peer===ws&&requestId!==undefined?{...frame,requestId}:frame));}catch{}
    }
  }
  webSocketClose(ws,code,reason){
    try{if(code===1006)ws.close();else ws.close(code,reason)}catch{}
  }
}
export default {
  async fetch(request,env) {
    let policy;
    try{policy=loadPolicy(env)}catch{return reply({error:'policy-invalid'},503)}
    if(!originAllowed(request,policy))return reply({error:'origin-denied'},403);
    if(new URL(request.url).pathname==='/health') return reply({status:'ok'});
    const url=new URL(request.url),pathname=url.pathname;
    // No credentials or opaque parameters in application URLs, including the
    // shell page itself. Cookies and authorization headers are separate.
    if(url.search)return reply({error:'unauthorized'},401);
    if(pathname==='/'||pathname==='/game'){
      if(request.method!=='GET')return reply({error:'method'},405);
      let page=renderedPage;
      for(const size of policy.mapSizes.slice(policy.mapSizes.indexOf(policy.mapMax)+1))
        page=page.replace(new RegExp('<option value="'+size+'"(?: selected)?>[^<]*</option>'),'');
      if(policy.domainCanary)page=page.replace('<option value="miniature">Miniature</option>','');
      if(policy.hosted)page=page.replace('<a id="diagnostic-link" href="/play">Diagnostic client</a>','')
        .replace('<html lang="en">','<html lang="en" data-hosted-owner="1">')
        .replace('id="room" value="local"','id="room" placeholder="Room name from invitation"')
        .replace('<label>Setup key<input id="setup-key" type="password" autocomplete="off" required></label>','')
        .replace('<label>Setup key<input id="admin-key" type="password" autocomplete="off"></label>','')
        .replace('Setup is available only to the host with the setup key.','Room creation and administration require the verified owner sign-in.')
        .replace('Private room administration (setup key required)','Private room administration (owner sign-in required)');
      return new Response(page,{headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' "+(url.protocol==='https:'?'wss:':'ws:')+'//'+url.host+"; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    }});
    }
    if(pathname==='/game-client.js')return new Response(renderedClient,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}});
    if(pathname.startsWith('/game-assets/')){
      const key=pathname.slice('/game-assets/'.length);
      if(!Object.hasOwn(visualAssets,key))return reply({error:'not-found'},404);
      return new Response(Uint8Array.from(atob(visualAssets[key]),c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/png','Cache-Control':'public,max-age=3600'}});
    }
    if(pathname==='/play'&&!policy.hosted) return new Response(playerPage,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
    try{
      if(pathname==='/rooms')return await createRoom(request,env,policy);
      if(pathname.startsWith('/rooms/'))return await adminRoom(request,env,policy,pathname);
      const room=roomName(request);
      if(!room)return reply({error:'not-found'},404);
      const credential=requestToken(request);
      if(!credential)return reply({error:'unauthorized'},401);
      if(roomConfig(request,env)){
        if(!fixtureAuth(request,env,credential))return reply({error:'unauthorized'},401);
      }else{
        // Unknown room IDs do not instantiate arbitrary room Durable Objects.
        // An active registry slot is the only route to a dynamically created room.
        if(!dynamicRoomName(room)||!await registry(env).roomExists(room,clock(env)))return reply({error:'unauthorized'},401);
      }
      return await env.GENERALS_ROOMS_DO.getByName(room).fetch(request);
    }catch{return reply({error:'room-unavailable'},503)}
  }
};
