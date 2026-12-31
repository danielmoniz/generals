import { DurableObject } from 'cloudflare:workers';
import { createMatch, restoreMatch, RULES_HASH } from '../headless/generated.mjs';
import { playerPage } from './player-page.mjs';

const reply=(value,status=200)=>Response.json(value,{status});
const roomName=request=>new URL(request.url).pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})$/)?.[1];
function roomConfig(request,env) {
  const rooms=JSON.parse(env.GENERALS_ROOMS);
  const room=roomName(request);
  return room && Object.hasOwn(rooms,room)?rooms[room]:null;
}
function authenticate(request,env) {
  const config=roomConfig(request,env);
  if(!config) return null;
  const protocols=(request.headers.get('Sec-WebSocket-Protocol')||'').split(',').map(p=>p.trim());
  const auth=request.headers.get('Authorization');
  const bearer=auth?.startsWith('Bearer ')?auth.slice(7):null;
  const protocolToken=protocols.includes('generals.v1')?protocols.find(p=>p.startsWith('token.'))?.slice(6):null;
  const token=bearer||protocolToken;
  if(!token) return null;
  const side=config.tokens.findIndex(t=>t===token);
  return side===0||side===1?{side,config,protocol:protocolToken?'generals.v1':null}:null;
}
export class GeneralsRoom extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY, seed INTEGER NOT NULL, options TEXT NOT NULL, rules_hash TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, side INTEGER NOT NULL, command TEXT NOT NULL)');
  }
  match(config) {
    if(this.cached) return this.cached;
    if(config) this.sql.exec('INSERT OR IGNORE INTO metadata VALUES (1, ?, ?, ?)',config.seed,JSON.stringify(config.options||{}),RULES_HASH);
    const {seed,options,rules_hash}=this.sql.exec('SELECT seed,options,rules_hash FROM metadata WHERE id=1').one();
    if(rules_hash!==RULES_HASH)throw new Error('rules-version-mismatch');
    const events=this.sql.exec('SELECT seq,side,command FROM events ORDER BY seq').toArray();
    const log=events.map(e=>({side:e.side,command:JSON.parse(e.command)}));
    const runtime=log.length?restoreMatch(seed,JSON.parse(options),log):createMatch(seed,JSON.parse(options));
    this.cached={runtime,seq:events.length?events.at(-1).seq:0};
    return this.cached;
  }
  frame(side) {
    const {runtime,seq}=this.match();
    return {type:'state',seq,view:runtime.observe(side)};
  }
  async fetch(request) {
    const auth=authenticate(request,this.env);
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
    if(new URL(request.url).pathname==='/play') return new Response(playerPage,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
    const room=roomName(request);
    if(!room)return reply({error:'not-found'},404);
    if(!authenticate(request,env))return reply({error:'unauthorized'},401);
    return env.GENERALS_ROOMS_DO.getByName(room).fetch(request);
  }
};
