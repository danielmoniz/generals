import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {Miniflare} from "miniflare";

const path=dirname(fileURLToPath(import.meta.url));
const tokens=[randomBytes(32).toString("hex"),randomBytes(32).toString("hex")];
const otherTokens=[randomBytes(32).toString("hex"),randomBytes(32).toString("hex")];
const headers=(side,ws=false,room="alpha")=>({Authorization:`Bearer ${(room==="alpha"?tokens:otherTokens)[side]}`,...(ws?{Upgrade:"websocket"}:{})});
const expected=(side,seq,turn,ownPosition)=>({type:"state",side,seq,turn,ownPosition});
const command=(seq,delta)=>({type:"move",seq,delta});

async function client(mf,side,room="alpha") {
  const response=await mf.dispatchFetch(`http://localhost/room/${room}`,{headers:headers(side,true,room)});
  assert.equal(response.status,101);
  const ws=response.webSocket;
  const messages=[],waiters=[];
  ws.addEventListener("message",e=>{
    const data=JSON.parse(e.data);
    const waiter=waiters.shift();
    if(waiter) waiter(data); else messages.push(data);
  });
  ws.accept();
  const receive=()=>messages.length?Promise.resolve(messages.shift()):
    new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("message timeout")),4000);
      waiters.push(value=>{clearTimeout(timer);resolve(value);});
    });
  return {ws,receive,send:value=>ws.send(typeof value==="string"?value:JSON.stringify(value))};
}

test("real local Durable Object: private views, validated alternate turns, persistence and reconnect",async()=>{
  const persist=await mkdtemp(join(tmpdir(),"generals-do-"));
  function runtime(){
    return new Miniflare({modules:true,scriptPath:join(path,"worker.mjs"),
      compatibilityDate:"2026-01-01",durableObjects:{ROOMS:{className:"Room",useSQLite:true}},
      durableObjectsPersist:persist,bindings:{ROOM_MEMBERS:JSON.stringify({alpha:tokens,other:otherTokens})}});
  }
  let mf=runtime();
  try {
    assert.equal((await mf.dispatchFetch("http://localhost/room/alpha")).status,401);
    assert.equal((await mf.dispatchFetch("http://localhost/room/alpha",{headers:{Upgrade:"websocket"}})).status,401);
    assert.equal((await mf.dispatchFetch("http://localhost/room/alpha",{headers:{Authorization:"Bearer invalid"}})).status,401);
    assert.equal((await mf.dispatchFetch("http://localhost/room/invalid%20room",{headers:headers(0)})).status,404);
    let a=await client(mf,0), b=await client(mf,1);
    assert.deepEqual(await a.receive(),expected(0,0,0,0));
    assert.deepEqual(await b.receive(),expected(1,0,0,4));
    const reject=async(c,value,error)=>{
      c.send(value);assert.deepEqual(await c.receive(),{type:"error",error});
    };
    await reject(b,command(0,-1),"wrong-turn");
    await reject(a,"{bad json","malformed");
    await reject(a,{...command(0,1),side:1},"invalid-command");
    await reject(a,command(0,7),"invalid-command");
    await reject(a,command(0,-1),"illegal-move");
    await reject(a,command(12,1),"stale-seq");
    a.send(command(0,1));
    assert.deepEqual(await a.receive(),expected(0,1,1,1));
    assert.deepEqual(await b.receive(),expected(1,1,1,4));
    await reject(a,command(0,1),"stale-seq");
    b.send(command(1,-1));
    assert.deepEqual(await a.receive(),expected(0,2,0,1));
    assert.deepEqual(await b.receive(),expected(1,2,0,3));
    assert.equal((await mf.dispatchFetch("http://localhost/room/other",{headers:headers(0)})).status,401);
    assert.equal((await mf.dispatchFetch("http://localhost/room/other",{headers:headers(0,true)})).status,401);
    assert.deepEqual(await (await mf.dispatchFetch("http://localhost/room/other",{headers:headers(0,false,"other")})).json(),expected(0,0,0,0));
    // Full runtime reconstruction is stronger than disconnect/reconnect alone.
    a.ws.close();b.ws.close();
    await mf.dispose();
    mf=runtime();
    a=await client(mf,0); b=await client(mf,1);
    assert.deepEqual(await a.receive(),expected(0,2,0,1));
    assert.deepEqual(await b.receive(),expected(1,2,0,3));
    a.send(command(2,1));
    assert.deepEqual(await a.receive(),expected(0,3,1,2));
    assert.deepEqual(await b.receive(),expected(1,3,1,3));
    await reject(b,command(1,-1),"stale-seq");
    a.ws.close();b.ws.close();
  } finally {await mf.dispose();await rm(persist,{recursive:true,force:true});}
});
