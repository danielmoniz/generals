// Minimal diagnostic browser client for the authoritative protocol. No game
// rules or hidden state are present in this client.
import {decodeWireFrame} from './wire-frame.mjs';
export const playerPage=String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Generals • Local room prototype</title>
<style>
:root{color-scheme:dark;font:16px system-ui;background:#121a1d;color:#eaf0e9}
body{margin:20px;max-width:1200px} h1{font-size:1.5rem;margin:0} p{line-height:1.5}
form{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin:15px 0}
label{display:grid;gap:4px;font-size:.85rem} input,button{font:inherit;padding:7px;border:1px solid #526462;border-radius:5px;background:#253435;color:inherit}
button:enabled{cursor:pointer} button:disabled{opacity:.5} button:focus-visible{outline:3px solid #ffd278}
#layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(235px,300px);gap:15px}
#map-wrap{overflow:auto} #map{display:grid;gap:3px;min-width:520px}
.tile{aspect-ratio:1;padding:3px;display:grid;place-content:center;position:relative;font-size:.7rem;min-width:0;overflow:hidden}
.tile[data-type="Grass"]{background:#465d38}.tile[data-type="Farm"]{background:#8e7540}
.tile[data-type="Tree"]{background:#345344}.tile[data-type="Water"]{background:#244b6b}
.tile[data-type="City"],.tile[data-type="Town"]{background:#666568}.tile[data-type="Mountain"]{background:#656259}
.tile[data-visible="false"]{filter:brightness(.55)}.tile.legal{outline:2px solid #7ce2be}
.tile .own{color:#9fe5ff;font-weight:700}.tile .enemy{color:#ffb19d;font-weight:700}
.tile .terrain{font-size:.62rem;white-space:nowrap}.tile .fire{color:#ffd278}
.unit{width:100%;text-align:left;margin:3px 0} .selected{border-color:#ffd278}
#status{font-weight:600} #error{color:#ffb19d} #actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
@media(max-width:700px){#layout{grid-template-columns:1fr}body{margin:12px}#map{min-width:480px}}
</style></head><body>
<h1>Generals <small> / local authoritative prototype</small></h1>
<p>Connect with your room and private role token. This diagnostic interface shows the server's legal choices, not the original game artwork.</p>
<form id="login"><label>Room<input id="room" value="local" autocomplete="off" required></label>
<label>Role token<input id="token" type="password" autocomplete="off" required></label><button id="connect">Connect</button></form>
<div id="status" role="status">Not connected</div><div id="error" role="alert"></div>
<main id="layout" hidden>
<div><div id="map-wrap"><div id="map" aria-label="Terrain map"></div></div>
<p>Blue names: your units. Orange names: visible opponents. Outlined tiles are legal destinations for the selected unit.</p></div>
<aside><h2>Units</h2><div id="units"></div><h2>Available actions</h2><div id="actions"></div><button id="end-turn">End turn</button></aside>
</main>
<script>
${decodeWireFrame.toString()}
const $=id=>document.getElementById(id);
let ws,frame,selected,pending=false;
function el(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
function send(command){if(!frame||pending||ws?.readyState!==1)return;pending=true;ws.send(JSON.stringify({seq:frame.seq,command}));render()}
function render(){
  if(!frame)return;
  const v=frame.view;
  $('layout').hidden=false;
  $('status').textContent='Player '+(v.side+1)+' • '+(v.winner===null?'Turn '+(v.turnCount+1)+' / Player '+(v.turn+1):v.winner==='draw'?'Draw — both players defeated':'Winner: Player '+(v.winner+1));
  $('status').dataset.seq=String(frame.seq);$('status').dataset.side=String(v.side);
  $('status').dataset.turn=String(v.turn);$('status').dataset.winner=String(v.winner);
  if(!v.own.some(u=>u.id===selected))selected=v.own[0]?.id;
  const actions=v.actions.filter(a=>a.unitId===selected);
  const moves=new Map(actions.filter(a=>a.kind==='move').map(a=>[a.target.x+','+a.target.y,a]));
  $('map').replaceChildren();$('map').style.gridTemplateColumns='repeat('+v.size.width+',minmax(0,1fr))';
  for(let y=0;y<v.size.height;y++)for(let x=0;x<v.size.width;x++){
    const tile=v.terrain[x][y],move=moves.get(x+','+y), b=el('button',undefined,'tile'+(move?' legal':''));
    b.dataset.x=x;b.dataset.y=y;b.dataset.type=tile.type;b.dataset.visible=String(tile.visible);
    b.append(el('span',tile.type,'terrain'));if(tile.fire)b.append(el('span','Fire','fire'));
    const own=v.own.filter(u=>u.at.x===x&&u.at.y===y), enemies=v.enemies.filter(u=>u.at.x===x&&u.at.y===y);
    for(const u of own)b.append(el('span',u.type,'own'));for(const u of enemies)b.append(el('span',u.type,'enemy'));
    b.title=tile.type+' ('+x+','+y+')'+(move?' — legal destination':'');
    b.disabled=pending||(!move&&!own.length);
    b.onclick=()=>{if(move)send(move);else if(own.length){selected=own[0].id;render()}};
    $('map').append(b);
  }
  $('units').replaceChildren();
  for(const u of v.own){
    const b=el('button',u.name+' • '+u.type+' • '+u.active+'/'+u.quantity+' • move '+u.movement,'unit'+(u.id===selected?' selected':''));
    b.dataset.unit=u.id;b.onclick=()=>{selected=u.id;render()};$('units').append(b);
  }
  $('actions').replaceChildren();
  for(const a of actions.filter(a=>a.kind!=='move')){
    const b=el('button',a.kind==='clearMove'?'Clear move':a.action.replaceAll('_',' '));b.dataset.action=a.action||a.kind;b.disabled=pending;b.onclick=()=>send(a);$('actions').append(b);
  }
  $('end-turn').disabled=pending||!v.actions.some(a=>a.kind==='endTurn');
}
$('end-turn').onclick=()=>send({kind:'endTurn'});
$('login').onsubmit=e=>{
  e.preventDefault();if(ws&&ws.readyState<2)ws.close();frame=null;selected=null;pending=false;
  $('layout').hidden=true;$('error').textContent='';$('status').textContent='Connecting…';
  const url=new URL('/room/'+encodeURIComponent($('room').value),location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(url,['generals.v1','token.'+$('token').value]);ws=socket;
  socket.onmessage=e=>{if(ws!==socket)return;let msg;try{msg=decodeWireFrame(JSON.parse(e.data))}catch{$('error').textContent='Invalid state received';socket.close();return;}pending=false;if(msg.type==='state'){frame=msg;$('error').textContent=''}else $('error').textContent=msg.error;render()};
  socket.onerror=()=>{if(ws===socket)$('error').textContent='Connection failed. Check the room and token.'};
  socket.onclose=()=>{if(ws===socket){pending=true;render();$('status').textContent='Disconnected — connect again to resume';$('end-turn').disabled=true}};
};
// Test harness can inspect only the same frame the browser has actually received.
Object.defineProperty(window,'generalsFrame',{get:()=>frame});
</script></body></html>`;
