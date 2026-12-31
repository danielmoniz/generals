import { DurableObject } from "cloudflare:workers";

function sideFor(request, env) {
  const candidate = request.headers.get("Authorization");
  const room = new URL(request.url).pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})$/)?.[1];
  const memberships = JSON.parse(env.ROOM_MEMBERS);
  const secrets = Object.hasOwn(memberships,room) ? memberships[room] : [];
  if (secrets[0] && candidate === `Bearer ${secrets[0]}`) return 0;
  if (secrets[1] && candidate === `Bearer ${secrets[1]}`) return 1;
  return null;
}
const reply = (value, status=200) => Response.json(value, {status});
const initial = () => ({seq:0, turn:0, positions:[0,4]});
const view = (state, side) => ({type:"state", seq:state.seq, turn:state.turn, side, ownPosition:state.positions[side]});

// Toy room only: no Generals gameplay rules are reproduced.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, json TEXT NOT NULL)");
    this.sql.exec("INSERT OR IGNORE INTO state VALUES (1, ?)", JSON.stringify(initial()));
  }
  state() {
    return JSON.parse(this.sql.exec("SELECT json FROM state WHERE id=1").one().json);
  }
  async fetch(request) {
    const side = sideFor(request, this.env);
    if (side === null) return reply({error:"unauthorized"},401);
    if (request.method !== "GET") return reply({error:"method"},405);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return reply(view(this.state(),side));
    const [client,server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({side});
    server.send(JSON.stringify(view(this.state(),side)));
    return new Response(null,{status:101,webSocket:client});
  }
  webSocketMessage(ws, message) {
    const {side} = ws.deserializeAttachment();
    const reject = error => ws.send(JSON.stringify({type:"error",error}));
    let action;
    if (typeof message !== "string" || message.length > 1024) return reject("malformed");
    try { action=JSON.parse(message); } catch { return reject("malformed"); }
    if (!action || Array.isArray(action) || typeof action !== "object" ||
        Object.keys(action).sort().join(",") !== "delta,seq,type" ||
        action.type !== "move" || !Number.isSafeInteger(action.seq) ||
        ![-1,1].includes(action.delta)) return reject("invalid-command");
    const state = this.state();
    if (action.seq !== state.seq) return reject("stale-seq");
    if (side !== state.turn) return reject("wrong-turn");
    const next = state.positions[side]+action.delta;
    if (next<0 || next>4) return reject("illegal-move");
    state.positions[side]=next;
    state.seq++;
    state.turn=1-side;
    // No await between check and commit; SQLite is authoritative.
    this.sql.exec("UPDATE state SET json=? WHERE id=1",JSON.stringify(state));
    for (const peer of this.ctx.getWebSockets()) {
      try { peer.send(JSON.stringify(view(state,peer.deserializeAttachment().side))); }
      catch { /* disconnected clients recover from persisted state */ }
    }
  }
  webSocketClose(ws, code, reason) { ws.close(code,reason); }
}
export default {
  async fetch(request,env) {
    const route = new URL(request.url).pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})$/);
    if (!route) return reply({error:"not-found"},404);
    if (sideFor(request,env) === null) return reply({error:"unauthorized"},401);
    return env.ROOMS.get(env.ROOMS.idFromName(route[1])).fetch(request);
  }
};
