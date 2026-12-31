import { DurableObject } from 'cloudflare:workers';
import { createMatch, restoreMatch, RULES_HASH } from '../headless/generated.mjs';
import { playerPage } from './player-page.mjs';
import { renderedPage, renderedClient, visualAssets } from './visual-assets.mjs';

// Dynamic rooms are a local/private setup prototype. Only the Worker can invoke
// setup/registry RPCs; those methods are never exposed as public routes.
const reply=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
const roomName=request=>new URL(request.url).pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})$/)?.[1];
const dynamicRoomName=room=>typeof room==='string'&&/^r_[a-f0-9]{32}$/.test(room);
const tokenPattern=/^[a-f0-9]{64}$/;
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
  const config=roomConfig(request,env);
  if(!config||!credential)return null;
  const side=config.tokens.findIndex(t=>sameToken(t,credential.token));
  return side===0||side===1?{side,config,protocol:credential.protocol}:null;
}
function registry(env) {
  return env.GENERALS_ROOMS_DO.getByName(registryName);
}
function roomLimit(env) {
  const configured=Number(env.GENERALS_MAX_ROOMS??16);
  return Number.isInteger(configured)&&configured>=1&&configured<=64?configured:16;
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
async function createRoom(request,env) {
  if(request.method!=='POST')return reply({error:'method'},405);
  if(!tokenPattern.test(env.GENERALS_SETUP_SECRET||'')||
    !sameToken(bearerToken(request),env.GENERALS_SETUP_SECRET))return reply({error:'unauthorized'},401);
  let options;
  try{options=await readCreateBody(request)}catch(error){
    const status=error.message==='body-too-large'?413:error.message==='unsupported-media-type'?415:400;
    return reply({error:status===400?'invalid-request':error.message},status);
  }
  // These two existing locations have complete climate data; the legacy
  // northern_ontario/idaho entries cannot initialize a real match.
  if(Object.hasOwn(options,'location')&&!['black_forest','test'].includes(options.location))return reply({error:'invalid-options'},400);
  const reg=registry(env);
  const room=await reg.reserveRoom(roomLimit(env));
  if(!room)return reply({error:'room-limit'},429);
  try{
    const seed=crypto.getRandomValues(new Uint32Array(1))[0];
    const tokens=[randomHex(32),randomHex(32)];
    const hashes=await Promise.all(tokens.map(tokenHash));
    const initialized=await env.GENERALS_ROOMS_DO.getByName(room).initializeRoom(seed,options,hashes);
    if(!initialized.ok){
      await reg.cancelPendingRoom(room);
      return reply({error:initialized.error},initialized.error==='invalid-options'?400:422);
    }
    await reg.activateRoom(room);
    // Only the authorized creator receives raw invitation tokens, once.
    return reply({room,tokens},201);
  }catch{
    await reg.cancelPendingRoom(room).catch(()=>{});
    return reply({error:'room-unavailable'},503);
  }
}
export class GeneralsRoom extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY, seed INTEGER NOT NULL, options TEXT NOT NULL, rules_hash TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, side INTEGER NOT NULL, command TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS members (side INTEGER PRIMARY KEY CHECK(side IN (0,1)), token_hash TEXT NOT NULL UNIQUE)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS room_registry (room TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0)');
  }
  reserveRoom(cap) {
    const count=this.sql.exec('SELECT COUNT(*) AS count FROM room_registry').one().count;
    if(count>=cap)return null;
    // No await between the quota check and reserving the new slot.
    const room='r_'+randomHex(16);
    this.sql.exec('INSERT INTO room_registry(room) VALUES (?)',room);
    return room;
  }
  activateRoom(room) {
    this.sql.exec('UPDATE room_registry SET active=1 WHERE room=?',room);
  }
  cancelPendingRoom(room) {
    this.sql.exec('DELETE FROM room_registry WHERE room=? AND active=0',room);
  }
  roomExists(room) {
    return this.sql.exec('SELECT room FROM room_registry WHERE room=? AND active=1',room).toArray().length===1;
  }
  initializeRoom(seed,options,hashes) {
    if(this.sql.exec('SELECT id FROM metadata').toArray().length)return {ok:false,error:'room-unavailable'};
    if(!Array.isArray(hashes)||hashes.length!==2||hashes[0]===hashes[1]||
      !hashes.every(h=>tokenPattern.test(h)))return {ok:false,error:'room-unavailable'};
    let runtime;
    try{
      // Original shared engine validates all game options and creates the match.
      runtime=createMatch(seed,options,{recordTrace:false});
    }catch(error){
      const invalid=/^(invalid-options$|invalid-option:|invalid-map-size$|invalid-factions$|invalid-location$|unsupported-option:|siege-disabled$|render_possible_moves-required$)/.test(error.message);
      return {ok:false,error:invalid?'invalid-options':'room-unavailable'};
    }
    this.ctx.storage.transactionSync(()=>{
      this.sql.exec('INSERT INTO metadata VALUES (1, ?, ?, ?)',seed,JSON.stringify(options),RULES_HASH);
      this.sql.exec('INSERT INTO members(side,token_hash) VALUES (0, ?), (1, ?)',hashes[0],hashes[1]);
    });
    this.cached={runtime,seq:0,views:new Map()};
    return {ok:true};
  }
  async authenticate(request) {
    const credential=requestToken(request);
    if(!credential)return null;
    // Fixtures are deliberately separate from created rooms.
    if(roomConfig(request,this.env))return fixtureAuth(request,this.env,credential);
    if(!dynamicRoomName(roomName(request)))return null;
    const hash=await tokenHash(credential.token);
    const members=this.sql.exec('SELECT side,token_hash FROM members').toArray();
    const member=members.find(m=>sameToken(m.token_hash,hash));
    return member?{side:member.side,protocol:credential.protocol}:null;
  }
  match(config) {
    if(this.cached) return this.cached;
    if(config) this.sql.exec('INSERT OR IGNORE INTO metadata VALUES (1, ?, ?, ?)',config.seed,JSON.stringify(config.options||{}),RULES_HASH);
    const {seed,options,rules_hash}=this.sql.exec('SELECT seed,options,rules_hash FROM metadata WHERE id=1').one();
    if(rules_hash!==RULES_HASH)throw new Error('rules-version-mismatch');
    const events=this.sql.exec('SELECT seq,side,command FROM events ORDER BY seq').toArray();
    const log=events.map(e=>({side:e.side,command:JSON.parse(e.command)}));
    const runtime=log.length?restoreMatch(seed,JSON.parse(options),log,{recordTrace:false}):createMatch(seed,JSON.parse(options),{recordTrace:false});
    this.cached={runtime,seq:events.length?events.at(-1).seq:0,views:new Map()};
    return this.cached;
  }
  frame(side) {
    const {runtime,seq,views}=this.match();
    if(!views.has(side))views.set(side,runtime.observe(side));
    return {type:'state',seq,view:views.get(side)};
  }
  async fetch(request) {
    const auth=await this.authenticate(request);
    if(!auth) return reply({error:'unauthorized'},401);
    if(request.method!=='GET') return reply({error:'method'},405);
    try{this.match(auth.config)}catch(error){return reply({error:error.message==='rules-version-mismatch'?'rules-version-mismatch':'room-unavailable'},409)}
    if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return reply(this.frame(auth.side));
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({side:auth.side});
    server.send(JSON.stringify(this.frame(auth.side)));
    const headers=auth.protocol?{'Sec-WebSocket-Protocol':auth.protocol}:{};
    return new Response(null,{status:101,webSocket:client,headers});
  }
  webSocketMessage(ws,message) {
    const {side}=ws.deserializeAttachment();
    const reject=error=>ws.send(JSON.stringify({type:'error',error}));
    if(typeof message!=='string'||message.length>4096) return reject('malformed');
    let input;
    try{input=JSON.parse(message)}catch{return reject('malformed')}
    if(!input||Array.isArray(input)||typeof input!=='object'||
       Object.keys(input).sort().join(',')!=='command,seq'||
       !Number.isSafeInteger(input.seq)||!input.command||typeof input.command!=='object') return reject('invalid-command');
    let match;
    try{
      match=this.match();
      if(input.seq!==match.seq)return reject('stale-seq');
      if(match.seq>=500)return reject('prototype-event-limit');
      // Only actual existing game rules and player's exposed legal actions are accepted.
      match.runtime.perform(side,input.command);
      const seq=match.seq+1;
      // No await between decision, persistence and broadcast.
      this.sql.exec('INSERT INTO events VALUES (?, ?, ?)',seq,side,JSON.stringify(input.command));
      match.seq=seq;
      match.views.clear();
    }catch(error){
      // Discard the speculative in-memory runtime on failure. Persisted event
      // history is authoritative and is replayed on the next request.
      this.cached=null;
      const safe=['wrong-turn','game-over','invalid-action','invalid-side'];
      return reject(safe.includes(error.message)?error.message:'action-failed');
    }
    for(const peer of this.ctx.getWebSockets()){
      try{peer.send(JSON.stringify(this.frame(peer.deserializeAttachment().side)))}catch{}
    }
  }
  webSocketClose(ws,code,reason){ws.close(code,reason)}
}
export default {
  async fetch(request,env) {
    if(new URL(request.url).pathname==='/health') return reply({status:'ok'});
    const pathname=new URL(request.url).pathname;
    if(pathname==='/game') return new Response(renderedPage,{headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    }});
    if(pathname==='/game-client.js')return new Response(renderedClient,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}});
    if(pathname.startsWith('/game-assets/')){
      const key=pathname.slice('/game-assets/'.length);
      if(!Object.hasOwn(visualAssets,key))return reply({error:'not-found'},404);
      return new Response(Uint8Array.from(atob(visualAssets[key]),c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/png','Cache-Control':'public,max-age=3600'}});
    }
    if(pathname==='/play') return new Response(playerPage,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
    if(new URL(request.url).pathname==='/rooms')return createRoom(request,env);
    const room=roomName(request);
    if(!room)return reply({error:'not-found'},404);
    const credential=requestToken(request);
    if(!credential)return reply({error:'unauthorized'},401);
    if(roomConfig(request,env)){
      if(!fixtureAuth(request,env,credential))return reply({error:'unauthorized'},401);
    }else{
      // Unknown room IDs do not instantiate arbitrary room Durable Objects.
      // An active registry slot is the only route to a dynamically created room.
      if(!dynamicRoomName(room)||!await registry(env).roomExists(room))return reply({error:'unauthorized'},401);
    }
    return env.GENERALS_ROOMS_DO.getByName(room).fetch(request);
  }
};
