// Projection-only renderer. It runs the shared deterministic known-state
// route planner for presentation only; no combat, RNG or opponent state.
const $=id=>document.getElementById(id);
const assets='/game-assets/';
const hostedOwner=document.documentElement.dataset.hostedOwner==='1';
const roads={
  spr_road:[0,1],spr_road_horizontal:[0,0],spr_road_vertical:[1,0],
  spr_road_top_left:[2,0],spr_road_top_right:[3,0],spr_road_bottom_right:[4,0],
  spr_road_bottom_left:[5,0],spr_road_no_top:[0,1],spr_road_no_right:[1,1],
  spr_road_no_bottom:[2,1],spr_road_no_left:[3,1],spr_road_all:[0,2]
};
let ws=null,frame=null,selected=null,inspected=null,inspectedEnemy=null,pending=false,connected=false,planningMode=false;
let pendingRoute=null,boardKey=null,pendingOrder=null,pendingTimer=null,actionFeedback=null,orderCounter=0;
// Deferred waypoints are local intentions, not transmitted commands. Only a
// correlated successful receipt advances the FIFO with the latest sequence.
let deferredRoute=[];
const routeKinds=['move','planMove','queueMove'];
function clearDeferred(){deferredRoute=[];}
function unitActionPreview(view,command,unit){
  if(command.kind!=='unitAction'||!unit||!view.actions.some(a=>a.kind==='unitAction'&&a.unitId===unit.id&&a.action===command.action))return null;
  const {x,y}=unit.at,tile=view.terrain[x]?.[y];
  if(!tile?.visible)return null;
  const labels={start_fire:'Starting fire',pillage:'Pillaging farm',sack:'Sacking settlement',capture:'Capturing settlement'};
  if(!labels[command.action])return null;
  // Existing terrain actions deterministically ignite a flammable tile and
  // ruin an unpillaged farm. Settlement amount/ownership is not predicted.
  const sprite=command.action==='start_fire'?'fire':command.action==='pillage'&&tile.type==='Farm'?'pillage':null;
  return {x,y,action:command.action,sprite,text:labels[command.action]+' — awaiting server'};
}
function displayedRoute(view,unit){
  if(!unit||pendingOrder?.seq!==frame.seq||pendingOrder?.command.unitId!==unit.id)return null;
  let preview=pendingOrder.preview;
  for(const command of deferredRoute){
    if(!preview)break;
    try{preview=RoutePlanner.preview(view.planning,{...unit,...preview},command)}catch{preview=null;}
  }
  return preview;
}
function deferWaypoint(unit,target){
  const order=pendingOrder;
  if(!order||order.seq!==frame.seq||order.command.unitId!==unit.id||!routeKinds.includes(order.command.kind))return false;
  const preview=displayedRoute(frame.view,unit);
  if(!preview?.plannedPath?.length){$('error').textContent='Wait for the first route to be confirmed before appending.';return false;}
  if(deferredRoute.length>=8){$('error').textContent='Wait for the queued waypoints to catch up.';return false;}
  const command={kind:'queueMove',unitId:unit.id,target};
  let next;try{next=RoutePlanner.preview(frame.view.planning,{...unit,...preview},command)}catch{}
  if(!next){$('error').textContent='Cannot append that waypoint using known terrain.';return false;}
  deferredRoute.push(command);$('error').textContent='';render();return true;
}
function clearPending(){clearTimeout(pendingTimer);pendingTimer=null;pendingOrder=null;pendingRoute=null;pending=false;}
const messages={
  'unauthorized':'The room or credential is invalid or expired.',
  'setup-expired':'The setup key has expired. Request a replacement from the host.',
  'credential-expired-or-revoked':'This player token has expired or been revoked. Ask the host for a replacement.',
  'room-expired-or-deleted':'This room has expired or been deleted.',
  'room-deleted':'This room has been deleted.',
  'room-limit':'The host has reached its room limit. Clean expired rooms or try later.',
  'rate-limit':'Too many requests. Wait a little before trying again.',
  'prototype-event-limit':'This match reached its safety limit. You can still view it, but no more actions are accepted.',
  'frame-limit':'The resulting state exceeds the configured match limit.',
  'invalid-action':'That order is unavailable. Choose a current legal action.',
  'action-failed':'The server could not safely complete that order. Reconnect to check the latest state.',
  'wrong-turn':'Wait for your turn.',
  'stale-seq':'The match changed. Use the latest displayed state.'
};
const messageFor=code=>messages[code]||String(code||'Request failed');
function el(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
function art(parent,path,cols=1,rows=1,x=0,y=0,z=0){
  const node=el('span',undefined,'tile-art');
  node.style.backgroundImage='url("'+assets+path+'")';
  node.style.backgroundSize=(cols*100)+'% '+(rows*100)+'%';
  node.style.backgroundPosition=(cols>1?x/(cols-1)*100:0)+'% '+(rows>1?y/(rows-1)*100:0)+'%';
  node.style.zIndex=z;node.setAttribute('aria-hidden','true');parent.append(node);return node;
}
function spriteName(u,v){
  const raw=(u.sprite||('spr_'+String(u.type).replaceAll(' ','_')+'_'+(v.factions?.[u.side]|| (u.side===0?'mongols':'romans')))).toLowerCase();
  const name=raw.replace(/^spr_/,'').replace(/\.png$/,'');
  return /^[a-z_]+$/.test(name)?'assets/unit_sprites/'+name+'.png':null;
}
function image(u,v,cls){
  const src=spriteName(u,v),node=el('img',undefined,cls);
  // Visible unit names already appear in the card or accessible tile label.
  // A failed PNG must not paint its ALT text over the tiny map tile.
  node.alt='';node.setAttribute('aria-hidden','true');
  node.onerror=()=>node.classList.add('sprite-unavailable');
  // The source is an allowlisted, build-time PNG, not player or server input.
  // Same data for both roles; no auth-dependent network failures on redraw.
  if(src&&Object.hasOwn(UNIT_SPRITES,src)){node.dataset.sprite=src;node.src='data:image/png;base64,'+UNIT_SPRITES[src]}
  else node.classList.add('sprite-unavailable');
  return node;
}
function dynamic(tile){return tile.visible?tile:(tile.lastKnown||{})}
function color(tile,v){
  const h=Math.ceil((Number(tile.height)||0)*255/3),base=v.ground||{r:87,g:109,b:20};
  const rgb=(r,g,b)=>'rgb('+[r,g,b].map(n=>Math.max(0,Math.min(255,Math.ceil(n)))).join(',')+')';
  if(tile.type==='Water')return rgb(0,128-h,255-h);
  if(tile.type==='Mountain')return rgb(128-h,128-h,128-h);
  return rgb(base.r-2/3*h,base.g-2/3*h,base.b-2/3*h);
}
function ownSelected(){return frame?.view.own.find(u=>u.id===selected)}
function canAct(){return connected&&!pending&&frame?.view.winner===null&&frame.view.turn===frame.view.side}
function send(command){
  if(!frame||pending||!connected||ws?.readyState!==1)return;
  pending=true;
  const requestId=String(++orderCounter),unit=frame.view.own.find(u=>u.id===command.unitId);
  let preview=null;
  // This is a view-only overlay, never part of the transmitted order.
  // If the known snapshot cannot produce a preview, fall back to normal
  // authoritative confirmation rather than invent a path or block the order.
  try{preview=RoutePlanner.preview(frame.view.planning,unit,command)}catch{}
  pendingOrder={seq:frame.seq,requestId,command,before:frame.view,preview,effect:unitActionPreview(frame.view,command,unit)};actionFeedback=null;$('error').textContent='';
  pendingRoute=routeKinds.includes(command.kind)?command.target:null;
  try{ws.send(JSON.stringify({seq:frame.seq,command,requestId}));}catch{clearPending();clearDeferred();$('error').textContent='Connection lost. Reconnect to check the latest state.';render();return}
  pendingTimer=setTimeout(()=>{if(pending)$('error').textContent='Still waiting for the server. Disconnect and rejoin to check whether the order was accepted; do not resend automatically.';},12000);
  render();
}
function selectUnit(id){selected=id;inspectedEnemy=null;planningMode=false;render()}
function target(x,y,queue=false){
  if(!connected||!frame||frame.view.winner!==null||frame.view.turn!==frame.view.side)return;
  const unit=ownSelected(),view=frame.view,tile=view.terrain[x]?.[y];
  if(!unit||!tile||tile.passable===false)return;
  // Shift+right-click during an in-flight route edit must remain responsive,
  // without sending a second command with the old authoritative sequence.
  if(pending){if(queue&&!deferWaypoint(unit,{x,y})&&!$('error').textContent)$('error').textContent='Finish the pending order before appending a different route.';return;}
  if(!canAct())return;
  if(unit.at.x===x&&unit.at.y===y&&!queue){
    const clear=view.actions.find(a=>a.kind==='clearMove'&&a.unitId===unit.id);
    if(clear)send(clear);
    return;
  }
  if(queue&&unit.canQueue){send({kind:'queueMove',unitId:unit.id,target:{x,y}});return}
  if(queue&&unit.plannedPath?.length){$('error').textContent='This route cannot be extended right now.';return;}
  // As before, Shift on an army without an existing route starts one.
  const move=view.actions.find(a=>a.kind==='move'&&a.unitId===unit.id&&a.target.x===x&&a.target.y===y);
  if(move){send(move);return}
  if(unit.canPlan){send({kind:'planMove',unitId:unit.id,target:{x,y}})}
}
const directions=[['top',0,-1],['right',1,0],['bottom',0,1],['left',-1,0]];
const arrowSprite={left:0,up:1,right:2,down:3};
// Legacy atlas: a blocked tile draws the double-red edge facing the battle.
const retreatEdge={left:'right',bottom:'top',right:'left',top:'bottom'};
function outline(parent,x,y,inRegion,path){
  for(const [i,[name,dx,dy]] of directions.entries()){
    if(!inRegion(x+dx,y+dy))art(parent,path,4,1,i,0,4);
  }
}
function drawTile(v,x,y,overlays){
  const tile=v.terrain[x][y],known=dynamic(tile),key=x+','+y,b=el('button',undefined,'tile');
  const own=v.own.filter(u=>u.at.x===x&&u.at.y===y),enemy=tile.visible?v.enemies.filter(u=>u.at.x===x&&u.at.y===y):[];
  const unit=own.find(u=>u.id===selected)||own[0]||enemy[0];
  b.dataset.x=x;b.dataset.y=y;b.dataset.type=tile.type;b.dataset.visible=String(tile.visible);
  b.style.backgroundColor=color(tile,v);
  if(tile.road){const [sx,sy]=roads[tile.roadSprite]||[0,1];art(b,'assets_test/road_textured02.png',6,3,sx,sy,1)}
  if(tile.supplyRoute)art(b,'assets/supply_route.png',1,1,0,0,1);
  if(tile.type==='Tree')art(b,'assets/Forest-32.png',2,1,known.ruined||known.burned?1:0,0,1);
  if(tile.type==='Farm')art(b,'assets/farm.png',2,1,known.pillaged||known.ruined?1:0,0,1);
  if(tile.type==='City')art(b,'assets/city_full.png',3,2,1,known.ruined||known.sacked?1:0,1);
  if(tile.type==='Town')art(b,'assets/town.png',3,1,known.ruined||known.sacked?2:0,0,1);
  // The original City sprite spans the adjacent horizontal tiles.
  for(const [dx,sx] of [[-1,2],[1,0]]){
    const adjacent=v.terrain[x+dx]?.[y];
    if(adjacent?.type==='City'&&!dynamic(adjacent).ruined&&!dynamic(adjacent).sacked)art(b,'assets/city_full.png',3,2,sx,0,1);
  }
  if(['City','Town'].includes(tile.type)&&[0,1].includes(known.owner)&&!known.ruined)art(b,'assets/flags.png',2,1,known.owner,0,1);
  if(known.fire)art(b,'assets/fire.png',1,1,0,0,2);
  if(!tile.visible)b.append(el('span',undefined,'fog'));
  if(unit&&$('overlay-units').checked){
    const node=image(unit,v,'unit-sprite');b.append(node);
    const fallback=el('span','◆','unit-fallback side-'+unit.side);fallback.setAttribute('aria-hidden','true');b.append(fallback);
    art(b,'assets/player_indicators.png',2,1,unit.side,0,4);
    if([...own,...enemy].some(u=>u.battle))art(b,'assets/Combat2.png',1,1,0,0,5).classList.add('battle-marker');
    if(own.length+enemy.length>1){
      // A mixed stack must not look like multiple armies of the chosen side.
      // Only count own and *currently visible* enemy armies in the projection.
      for(const [side,armies] of [[v.side,own],[1-v.side,enemy]])if(armies.length){
        const badge=el('span',String(armies.length),'unit-badge side-'+side+(own.length&&enemy.length?' mixed':''));
        badge.setAttribute('aria-hidden','true');b.append(badge);
      }
    }
  }
  if(tile.visible&&$('overlay-sight').checked){
    outline(b,x,y,(px,py)=>!v.terrain[px]?.[py]||v.terrain[px][py].visible,'assets_test/box_surround_32.png');
  }
  if($('overlay-supply').checked&&overlays.supply.has(key)){
    outline(b,x,y,(px,py)=>!v.terrain[px]?.[py]||overlays.supply.has(px+','+py),'assets_test/box_surround_teal.png');
  }
  if($('overlay-moves').checked)for(const direction of overlays.moves.get(key)||[]){
    if(Object.hasOwn(arrowSprite,direction))art(b,'assets_test/movement_arrows_32.png',4,1,arrowSprite[direction],0,4);
  }
  if($('overlay-retreat').checked)for(const direction of overlays.blocks.get(key)||[]){
    if(Object.hasOwn(retreatEdge,direction)){
      const edge=el('span',undefined,'retreat-block retreat-'+retreatEdge[direction]);
      edge.dataset.direction=direction;edge.setAttribute('aria-hidden','true');b.append(edge);
    }
  }
  const title=[tile.name||tile.type,'('+x+','+y+')',tile.visible?'Visible':'Last known terrain',
    ...own.map(u=>u.name+' (own '+u.type+')'),...enemy.map(u=>(u.name||u.type)+' (visible enemy '+u.type+')'),
    [...own,...enemy].some(u=>u.battle)?'Battle in progress':null,
    ...($('overlay-retreat').checked?(overlays.blocks.get(key)||[]).map(d=>'Retreat blocked ('+d+')'):[])].filter(Boolean).join(' · ');
  b.dataset.baseTitle=title;
  b.onclick=e=>{if(e.shiftKey){target(x,y,true);return;}inspected={x,y};inspectedEnemy=!planningMode&&!own.length?enemy[0]?.id||null:null;if(!planningMode&&own.length){const i=own.findIndex(u=>u.id===selected);selected=own[(i+1)%own.length].id}render()};
  return b;
}
function decorateTile(b,moves,path,turns,selectedAt,optimistic,zone,enemyRange){
  const x=Number(b.dataset.x),y=Number(b.dataset.y),key=x+','+y;
  const hasMove=moves.has(key),planned=path.has(key),turn=turns.get(key),now=planned&&turn===1;
  const queuedTarget=deferredRoute.at(-1)?.target||pendingRoute;
  const target=pendingOrder?.command.unitId===selected&&queuedTarget?.x===x&&queuedTarget?.y===y;
  const effect=pendingOrder?.seq===frame.seq&&pendingOrder.effect?.x===x&&pendingOrder.effect?.y===y?pendingOrder.effect:null;
  let effectMarker=b.querySelector('.pending-effect');
  if(effectMarker?.dataset.action!==effect?.action){effectMarker?.remove();effectMarker=null;}
  if(effect&&!effectMarker){
    effectMarker=el('span',undefined,'pending-effect');
    effectMarker.dataset.action=effect.action;effectMarker.setAttribute('aria-hidden','true');
    if(effect.sprite==='fire')art(effectMarker,'assets/fire.png',1,1,0,0,2);
    if(effect.sprite==='pillage')art(effectMarker,'assets/farm.png',2,1,1,0,1);
    effectMarker.append(el('span','…','pending-effect-badge'));b.append(effectMarker);
  }
  const stop=zone.has(key),estimate=enemyRange.has(key);
  let zoneMarker=b.querySelector('.zone-marker');
  if(stop||estimate){
    if(!zoneMarker){zoneMarker=el('span',undefined,'zone-marker');zoneMarker.setAttribute('aria-hidden','true');b.append(zoneMarker)}
    zoneMarker.classList.toggle('enemy-stop-zone',stop);zoneMarker.classList.toggle('enemy-range-estimate',estimate);
  }else if(zoneMarker)zoneMarker.remove();
  b.classList.toggle('legal',hasMove);
  b.classList.toggle('planned',planned);
  b.classList.toggle('optimistic-route',planned&&optimistic);
  b.classList.toggle('planned-now',now);
  b.classList.toggle('planned-later',planned&&!now);
  for(let i=1;i<=4;i++)b.classList.toggle('route-color-'+i,planned&&Number.isInteger(turn)&&(turn-1)%4+1===i);
  b.classList.toggle('selected',selectedAt?.x===x&&selectedAt?.y===y);
  b.classList.toggle('pending-target',target);
  b.classList.toggle('inspected',inspected?.x===x&&inspected?.y===y);
  // Inspection and selection are local, even while a server command is pending.
  // Sending commands is still guarded by canAct()/send().
  b.disabled=false;
  const title=b.dataset.baseTitle+(hasMove?' · reachable this turn':'')+(stop?' · enemy influence: stop here unless directly attacking':'')+(estimate?' · estimated enemy range from known terrain':'')+
    (now?' · planned this turn':planned?(turn?' · planned for turn '+turn:' · planned for later'):'')+
    (planned&&optimistic?' · local preview awaiting server':'')+(target?' · awaiting server':'')+(effect?' · '+effect.text:'');
  b.title=title;b.setAttribute('aria-label',title);
}
function updateWill(v){
  $('will').replaceChildren();
  const group=el('div',undefined,'will-group');
  v.will.forEach((score,i)=>{
    const label=el('span',i===0?'B':'W'),track=el('span',undefined,'will-track'),bar=el('span',undefined,i===0?'blue':'white');
    bar.style.width=Math.max(0,Math.min(100,score))+'%';track.append(bar);track.title=(i===0?'Blue':'White')+' will to fight: '+Math.round(score);group.append(label,track);
  });
  $('will').append(group);
}
// Fit is a presentation preference only. Reserve the full desktop sidebar
// and common controls, never shrink past a usable tile size on narrow screens.
// Explicit zoom presets remain fixed; the map viewport then scrolls naturally.
function updateMapZoom(){
  if(!frame)return;
  const {width,height}=frame.view.size,zoom=$('zoom'),layout=$('layout');
  const mobile=window.matchMedia('(max-width:760px)').matches;
  const availableWidth=layout.clientWidth-(mobile?0:322)-12;
  const availableHeight=Math.max(300,window.innerHeight-180)-12;
  const fit=Math.floor(Math.min(40,availableWidth/width,availableHeight/height));
  const tile=zoom.value==='fit'?Math.max(mobile?32:24,fit):Number(zoom.value);
  document.documentElement.style.setProperty('--tile',tile+'px');
  layout.style.setProperty('--board-width',(width*tile+10)+'px');
}
const windDetails={
  '0,-1':['↑','North'],'1,-1':['↗','Northeast'],'1,0':['→','East'],
  '1,1':['↘','Southeast'],'0,1':['↓','South'],'-1,1':['↙','Southwest'],
  '-1,0':['←','West'],'-1,-1':['↖','Northwest'],'0,0':['○','Calm']
};
function updateWeather(v){
  const wind=v.weather.wind||[0,0], [symbol,direction]=windDetails[wind.join(',')]||['—','Unknown'];
  const precipitation=v.weather.rain?'Rain':'Dry', indicator=el('span',undefined,'wind-indicator');
  const glyph=el('span',symbol,'wind-glyph');glyph.setAttribute('aria-hidden','true');
  indicator.append(el('span','Wind','wind-name'),glyph,el('span',direction,'wind-name'));
  indicator.title='Wind: '+direction;
  $('weather').replaceChildren(el('span',precipitation),indicator);
}
function render(){
  if(!frame)return;
  const v=frame.view;$('game').hidden=false;
  if(!v.own.some(u=>u.id===selected))selected=v.own[0]?.id;
  const colors=['Blue','White'],win=v.winner;
  const faction=side=>(v.factions?.[side]||colors[side]).replace(/^./,c=>c.toUpperCase());
  const outcome=win==='draw'?'Draw — both sides defeated':win!==null?(win===v.side?'Victory — ':'Defeat — ')+faction(win)+' wins':'';
  $('status').textContent=!connected?'Disconnected — resume with your player token':win!==null?outcome:pending?'Submitting order…':colors[v.side]+' • Turn '+(v.turnCount+1)+' • '+colors[v.turn]+' to move';
  $('terminal-result').hidden=win===null;
  $('terminal-result').textContent=win===null?'':outcome+' • Final will to fight: '+colors[0]+' '+Math.round(v.will[0])+'%, '+colors[1]+' '+Math.round(v.will[1])+'%. Leave this match to start or join another.';
  $('disconnect').textContent=win===null?'Disconnect':'Leave match';
  $('action-result').textContent=pendingOrder?.effect&&pendingOrder.command.unitId===selected?pendingOrder.effect.text:actionFeedback&&actionFeedback.unitId===selected?actionFeedback.text:'';
  $('status').dataset.seq=String(frame.seq);$('status').dataset.side=String(v.side);$('status').dataset.turn=String(v.turn);$('status').dataset.winner=String(win);
  updateWeather(v);updateWill(v);
  const u=ownSelected(),actions=v.actions.filter(a=>a.unitId===selected);
  if(!connected||v.turn!==v.side||win!==null||!u)planningMode=false;
  const planner=$('plan-mode');planner.disabled=!canAct()||!u?.canPlan;planner.setAttribute('aria-pressed',String(planningMode));planner.textContent=planningMode?'Choosing destination — cancel':'Choose destination';
  if(!v.enemies.some(e=>e.id===inspectedEnemy))inspectedEnemy=null;
  const zone=new Set(),enemyRange=new Set();
  if(v.planning&&u&&$('overlay-influence').checked){
    const context=RoutePlanner.influenceContext(v.planning.stops,v.planning.enemies,v.planning.friendly,u.at,v.size);
    const knownFires=new Set(v.planning.fires.map(p=>p.x+','+p.y));
    for(const ring of context.rings)for(const p of ring.points){
      const key=p.x+','+p.y;
      if(v.planning.weights[p.x][p.y]>0&&!knownFires.has(key))zone.add(key);
    }
  }
  const inspectedHostile=v.enemies.find(e=>e.id===inspectedEnemy);
  if(inspectedHostile)for(const p of RoutePlanner.enemyEstimate(v,inspectedEnemy,PUBLIC_MOVEMENT[inspectedHostile.type]))enemyRange.add(p.x+','+p.y);
  $('range-note').textContent=inspectedHostile?(inspectedHostile.battle?'Enemy range estimate unavailable in battle.':'Estimated range of '+inspectedHostile.name+' · base movement, your known terrain; may differ from actual movement.') : '';
  const moves=new Map(actions.filter(a=>a.kind==='move').map(a=>[a.target.x+','+a.target.y,a]));
  const preview=displayedRoute(v,u);
  const displayed=preview||u;
  const path=new Set((displayed?.plannedPath||[]).map(p=>p.x+','+p.y));
  const turns=new Map();
  for(const p of displayed?.plannedTurns||[]){const key=p.x+','+p.y;if(!turns.has(key))turns.set(key,p.turn);}
  // Older frames can still render first-turn vs future without speculation.
  for(const p of displayed?.plannedThisTurn||[])turns.set(p.x+','+p.y,1);
  const board=$('board'),firstBoard=!boardKey;board.style.setProperty('--cols',v.size.width);
  updateMapZoom();
  const projected=v.overlays||{},byPoint=items=>{
    const result=new Map();for(const item of items||[]){const key=item.at.x+','+item.at.y;
      if(!result.has(key))result.set(key,[]);result.get(key).push(item.direction)}
    return result;
  };
  const overlays={moves:byPoint(projected.enemyMoves),blocks:byPoint(projected.retreatBlocks),
    supply:new Set((projected.supplyReach||[]).map(p=>p.x+','+p.y))};
  $('supply-overlay-label').hidden=!projected.citySupplyEnabled;
  // Route edits, pending state and inspection leave board artwork unchanged.
  // Preserve the existing tile/image elements on those renders (especially
  // private no-store assets), and update path/legal/pending marks in-place.
  // Any visual terrain, unit, overlay, or selected-stack change rebuilds.
  const unitArt=({plannedPath,plannedThisTurn,plannedTurns,plannedTarget,canQueue,...unit})=>unit;
  const selectedStack=u&&v.own.filter(other=>other.at.x===u.at.x&&other.at.y===u.at.y).length>1?selected:null;
  const key=JSON.stringify([v.size,v.ground,v.factions,v.terrain,
    v.own.map(unitArt),v.enemies.map(unitArt),projected,selectedStack,
    ...['overlay-units','overlay-sight','overlay-supply','overlay-moves','overlay-retreat'].map(id=>$(id).checked)]);
  if(boardKey!==key||board.children.length!==v.size.width*v.size.height){
    const fragment=document.createDocumentFragment();
    for(let y=0;y<v.size.height;y++)for(let x=0;x<v.size.width;x++)fragment.append(drawTile(v,x,y,overlays));
    board.replaceChildren(fragment);boardKey=key;
  }
  for(const tile of board.children)decorateTile(tile,moves,path,turns,u?.at,!!preview,zone,enemyRange);
  // On a scrollable first view (especially a phone joining the White side),
  // show the starting army rather than leaving the camera on the far edge.
  if(firstBoard&&u){
    const wrap=$('board-wrap'),tile=board.children[u.at.y*v.size.width+u.at.x];
    if(tile){const t=tile.getBoundingClientRect(),r=wrap.getBoundingClientRect();wrap.scrollBy(t.left+t.width/2-r.left-wrap.clientWidth/2,t.top+t.height/2-r.top-wrap.clientHeight/2);}
  }
  $('unit-title').textContent=colors[v.side]+' army · '+(v.factions?.[v.side]?.replace(/^./,c=>c.toUpperCase())||'');
  $('units').replaceChildren();
  for(const [i,unit] of v.own.entries()){
    const b=el('button',undefined,'unit-card'+(unit.id===selected?' selected':''));b.dataset.unit=unit.id;
    b.append(image(unit,v));const text=el('div');text.append(el('strong',(i+1)+'. '+unit.name),el('small',unit.type+' · '+unit.active+'/'+unit.quantity+' · move '+Number(unit.movement).toFixed(1)));
    if(pendingOrder?.command.unitId===unit.id){b.classList.add('pending-unit');text.append(el('small','Order awaiting server'));}
    b.append(text);b.onclick=()=>selectUnit(unit.id);$('units').append(b);
  }
  $('selected-info').replaceChildren();
  if(u){
    $('selected-info').append(el('strong',u.name+' · '+u.type));
    const stats=el('div',undefined,'stats');
    for(const text of ['Active: '+u.active,'Injured: '+(u.injured??(u.quantity-u.active)),
      'Supply: '+u.supply+(u.maxSupply!==undefined?'/'+u.maxSupply:''),'Movement: '+Number(u.movement).toFixed(1)+'/'+u.maxMovement,
      'Dissent: '+Number(u.dissent||0).toFixed(2),u.battle?'In battle':'No battle',
      displayed.plannedTarget?'Target: '+displayed.plannedTarget.x+','+displayed.plannedTarget.y:'No planned move'])stats.append(el('span',text));
    const a=u.armyStats,fmt=n=>Number(n).toLocaleString(undefined,{maximumFractionDigits:2});
    if(a){
      const stat=(key,label,description)=>{
        if(!Number.isFinite(a[key]))return;
        const node=el('span',label+': '+fmt(a[key]));node.dataset.stat=key;
        if(description)node.title=description;stats.append(node);
      };
      stat('attack','Attack','Base combat ability; terrain, mood and circumstances can change the result.');
      stat('defense','Defence','Base defensive ability; terrain, mood and circumstances can change the result.');
      stat('sightRadius','Sight radius','Maximum sight radius; terrain and visibility rules may reduce it.');
      stat('pillagePerActive','Pillage / active','Settlement supply-taking capacity per active soldier; capped by remaining stores.');
      stat('supplyPerTroop','Supply / troop','Nominal supply needed by one troop each turn.');
      stat('supplyUsePerTurn','Supply / turn','Nominal full-army use before local and city supplies are applied.');
    }
    $('selected-info').append(stats);
    if(a?.specialAbilities?.length){
      const abilities=el('div','Abilities: '+a.specialAbilities.map(s=>s.replace(/^./,c=>c.toUpperCase())).join(', '));
      abilities.dataset.stat='specialAbilities';$('selected-info').append(abilities);
    }
    if(a?.mood){
      const mood=el('div','Mood: '+a.mood.status+(a.mood.improving?', improving':''));mood.dataset.stat='mood';
      if(a.mood.reasons.length)mood.append(el('small',' · '+a.mood.reasons.join(', ')));
      $('selected-info').append(mood);
    }
  }
  $('tile-info').replaceChildren();$('tile-actions').replaceChildren();
  if(inspected){
    const {x,y}=inspected,tile=v.terrain[x]?.[y];
    if(tile){
      const known=dynamic(tile);
      $('tile-info').append(el('strong',(tile.name||tile.type)+' ('+x+','+y+')'),el('div',tile.visible?'Visible now':'Remembered terrain'));
      if([0,1].includes(known.owner))$('tile-info').append(el('div','Owner: '+colors[known.owner]));
      if(known.fire||known.ruined||known.pillaged||known.sacked)$('tile-info').append(el('div',[known.fire?'Fire':null,known.sacked?'Fully sacked':known.ruined?'Ruined':null,known.pillaged?'Pillaged':null].filter(Boolean).join(' · ')));
      if(tile.road)$('tile-info').append(el('div',tile.supplyRoute?'Road · supply route':'Road'));
      if(Number.isFinite(known.population))$('tile-info').append(el('div',(tile.visible?'Population: ':'Last known population: ')+Math.round(known.population).toLocaleString()));
      if(tile.visible&&['City','Town'].includes(tile.type)&&Number.isFinite(tile.supply))$('tile-info').append(el('div','Settlement supply stores: '+Math.round(tile.supply).toLocaleString()));
      for(const army of [...v.own,...v.enemies].filter(e=>e.at.x===x&&e.at.y===y))$('tile-info').append(el('div',(army.name||army.type)+' · '+army.type+' · '+(army.active??army.quantity)+'/'+army.quantity+' active · '+(army.side===v.side?'Own':'Enemy')+(army.battle?' · In battle':'')));
      if((canAct()||pendingOrder&&pendingOrder.command.unitId===u?.id&&routeKinds.includes(pendingOrder.command.kind))&&u&&tile.passable!==false){
        const move=moves.has(x+','+y),here=u.at.x===x&&u.at.y===y,clear=actions.some(a=>a.kind==='clearMove');
        if(canAct()&&(move||u.canPlan)&&!here){const b=el('button',move?'Move here':'Plan route');b.id='move-here';b.onclick=()=>target(x,y);$('tile-actions').append(b)}
        if((u.canQueue||preview?.plannedPath?.length)&&!here){const b=el('button','Queue here');b.id='queue-here';b.onclick=()=>target(x,y,true);$('tile-actions').append(b)}
        if(canAct()&&here&&clear){const b=el('button','Clear route');b.id='clear-here';b.onclick=()=>target(x,y);$('tile-actions').append(b)}
      }
    }
  }else $('tile-info').append(el('span','Select a tile to inspect terrain and visible armies.'));
  $('actions').replaceChildren();
  for(const a of actions.filter(a=>a.kind!=='move')){
    const label=a.kind==='clearMove'?'Clear route':a.action==='sack'?'Sack settlement':a.action?.replaceAll('_',' ')||a.kind;
    const b=el('button',label);b.dataset.action=a.action||a.kind;b.disabled=!canAct();b.onclick=()=>send(a);$('actions').append(b);
    if(a.action==='sack')b.title='Take settlement supplies, using half your maximum movement. It is fully sacked and ruined once its stores are exhausted.';
  }
  $('end-turn').disabled=!canAct()||!v.actions.some(a=>a.kind==='endTurn');
  $('surrender').disabled=!connected||pending||win!==null||!v.capabilities?.surrender;
  $('active-battles').replaceChildren();
  if(v.activeBattles?.length){
    $('active-battles').append(el('h3','Active battles'));
    // Selected participating army's battle comes first; other own battles
    // remain available without exposing unrelated fights.
    const battles=[...v.activeBattles].sort((a,b)=>Number(b.own.units.some(u=>u.id===selected))-Number(a.own.units.some(u=>u.id===selected)));
    for(const b of battles){
      const report=el('div',undefined,'battle-summary');
      report.dataset.battle=b.at.x+','+b.at.y;
      report.append(el('strong','Battle at '+b.at.x+','+b.at.y+' · '+b.rounds+' round'+(b.rounds===1?'':'s')));
      for(const group of [b.own,b.opponent]){
        if(!group){report.append(el('small','Opponent details currently out of sight.','muted'));continue}
        const section=el('div',undefined,'battle-side');
        section.append(el('strong',colors[group.side]+' · '+group.role),
          el('div',group.active.toLocaleString()+' active · '+group.injured.toLocaleString()+' injured · '+group.quantity.toLocaleString()+' total'));
        if(group.casualties!==null)section.append(el('div',group.casualties.toLocaleString()+' casualties last resolution','muted'));
        for(const unit of group.units)section.append(el('div',unit.name+' · '+unit.type+(unit.rank===undefined?'':' · Rank '+unit.rank)+' · '+unit.active.toLocaleString()+' active','battle-unit'));
        for(const update of group.updates)section.append(el('div',update.name+' · '+update.event+' · '+update.active.toLocaleString()+' active','battle-unit'));
        report.append(section);
      }
      $('active-battles').append(report);
    }
  }
  $('recent-battles').replaceChildren();
  if(v.recentBattles?.length){
    $('recent-battles').append(el('h3','Recent battles'));
    for(const b of v.recentBattles.slice(-3).reverse()){
      const report=el('div',undefined,'muted');
      report.append(el('strong','Turn '+(Math.floor(b.turn)+1)+(b.turn%1===0?'':' resolution')+' · '+b.at.x+','+b.at.y+' · '+(b.winner===null?'No winner':colors[b.winner]+' won')));
      for(const update of b.ownUpdates)report.append(el('div',update.name+' · '+update.event+' · '+update.active+' active'));
      $('recent-battles').append(report);
    }
  }
  $('turn-hint').textContent=win!==null?'Game complete. No further orders can be given.':pendingRoute?'Waiting for server to confirm route'+(deferredRoute.length?' · '+deferredRoute.length+' queued waypoint'+(deferredRoute.length===1?'':'s'):'')+'…':pending?'Waiting for an authoritative response.':v.turn===v.side?'Order your units and end the turn.':'Waiting for the other player. Live opponent positions are hidden.';
}
// Report observed changes from the authoritative next frame, not an optimistic
// simulation. Only the player's own unit and currently visible settlement are used.
function reportOrder(order,next){
  if(!order||next.seq!==order.seq+1||order.command.kind!=='unitAction')return '';
  const before=order.before,prior=before.own.find(u=>u.id===order.command.unitId),after=next.view.own.find(u=>u.id===order.command.unitId);
  if(!prior)return '';
  const {x,y}=prior.at,oldTile=before.terrain[x]?.[y],newTile=next.view.terrain[x]?.[y];
  if(!oldTile?.visible||!newTile?.visible)return '';
  if(order.command.action==='start_fire')return newTile.fire?'Fire started.':'Fire order accepted.';
  if(order.command.action==='pillage')return newTile.pillaged?'Farm pillaged.':'Pillage order accepted.';
  if(order.command.action==='capture')return newTile.owner===before.side?'Settlement captured.':'Capture order accepted.';
  if(order.command.action!=='sack'||!Number.isFinite(oldTile.supply)||!Number.isFinite(newTile.supply))return '';
  const fmt=n=>Math.round(n).toLocaleString();
  return 'Sack: '+fmt(oldTile.supply)+' → '+fmt(newTile.supply)+' settlement supplies. '+(newTile.sacked?'Fully sacked; settlement ruined.':'Stores remain; settlement not yet fully sacked.')+(after?' Your army supply: '+fmt(prior.supply)+' → '+fmt(after.supply)+'.':'');
}
function connect(){
  if(ws&&ws.readyState<2)ws.close();
  clearPending();clearDeferred();actionFeedback=null;frame=null;selected=null;inspected=null;inspectedEnemy=null;connected=false;planningMode=false;boardKey=null;
  $('error').textContent='';$('game').hidden=true;$('connect').disabled=true;
  const room=$('room').value.trim(),token=$('token').value.trim();
  if(!/^[a-zA-Z0-9_-]{1,64}$/.test(room)||!token){$('error').textContent='Enter a valid room and private token.';$('connect').disabled=false;return}
  const url=new URL('/room/'+encodeURIComponent(room),location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';
  let socket;
  try{socket=new WebSocket(url,['generals.v1','token.'+token])}catch{$('error').textContent='Invalid room token.';$('connect').disabled=false;return}
  ws=socket;
  socket.onmessage=e=>{
    if(ws!==socket)return;
    let msg;try{msg=decodeWireFrame(JSON.parse(e.data))}catch{clearPending();clearDeferred();$('error').textContent='Invalid state received; reconnect.';socket.close();return;}
    const order=pendingOrder,matched=!!order&&(msg.requestId===order.requestId);
    if(msg.type==='state'){
      // Only a correlated receipt can unlock an in-flight command. A new
      // frame from another tab invalidates its local preview, but don't send
      // another order until the original command is acknowledged/rejected.
      const {requestId,...state}=msg;
      const newer=!frame||state.seq>frame.seq;
      if(newer){
        if(order&&!matched&&state.seq>order.seq){order.preview=null;order.effect=null;pendingRoute=null;clearDeferred();}
        frame=state;connected=true;$('setup-grid').hidden=true;$('error').textContent='';
        if(!$('admin-room').value)$('admin-room').value=room;
        actionFeedback=null;
      }
      if(matched){
        const feedback=reportOrder(order,state);
        clearPending();
        if(feedback)actionFeedback={unitId:order.command.unitId,text:feedback};
        // A competing tab may have supplied newer state before this receipt;
        // never replay queued intents against a different authoritative revision.
        if(deferredRoute.length){
          const next=deferredRoute.shift(),unit=frame.view.own.find(u=>u.id===next.unitId);
          if(frame.seq===state.seq&&state.seq===order.seq+1&&canAct()&&unit?.canQueue){
            let legal;try{legal=RoutePlanner.preview(frame.view.planning,unit,next)}catch{}
            if(legal){send(next);return;}
          }
          clearDeferred();$('error').textContent='Queued waypoints cancelled because the confirmed route changed.';
        }
      }
      if(!newer&&!matched)return;
    }else{
      // Legacy uncorrelated protocol errors (e.g. rate limit) are safe with a
      // single in-flight request. Never clear a newer request for an older ID.
      if(msg.requestId!==undefined&&!matched)return;
      if(order){clearPending();clearDeferred();}
      $('error').textContent=messageFor(msg.error);
      if(['credential-expired-or-revoked','room-expired-or-deleted','room-deleted'].includes(msg.error)){
        connected=false;socket.close();$('setup-grid').hidden=false;$('connect').disabled=false;
      }
    }
    render();
  };
  socket.onerror=()=>{if(ws===socket){$('error').textContent='Unable to connect. Check the room and player token.';$('connect').disabled=false}};
  socket.onclose=e=>{if(ws===socket){connected=false;clearPending();clearDeferred();$('setup-grid').hidden=false;$('connect').disabled=false;if(e.reason)$('error').textContent=messageFor(e.reason);render()}};
}
// Delegate right-button input to the stable board. Browsers can deliver
// contextmenu after a synchronous board redraw removes the original tile;
 // capture it at document level when the gesture began on the board.
const boardInput=$('board');
let boardRightGestureUntil=0;
function inputTile(e){const tile=e.target.closest?.('.tile');return tile&&boardInput.contains(tile)?tile:null;}
boardInput.addEventListener('pointerdown',e=>{
  const tile=inputTile(e);
  if(e.button!==2||!tile)return;
  e.preventDefault();boardRightGestureUntil=performance.now()+2000;
  target(Number(tile.dataset.x),Number(tile.dataset.y),e.shiftKey);
},true);
document.addEventListener('pointerdown',e=>{if(e.button!==2||!inputTile(e))boardRightGestureUntil=0;},true);
document.addEventListener('mousedown',e=>{
  if(e.button===2&&(inputTile(e)||performance.now()<boardRightGestureUntil))e.preventDefault();
},true);
document.addEventListener('contextmenu',e=>{
  if(boardInput.contains(e.target)||performance.now()<boardRightGestureUntil)e.preventDefault();
  boardRightGestureUntil=0;
},true);
// Firefox intentionally bypasses site contextmenu cancellation on physical
// Shift+right-click. Shift+left-click uses exactly the same queue command
// without invoking that browser-native override.
$('join-form').onsubmit=e=>{e.preventDefault();connect()};
$('disconnect').onclick=()=>{if(ws)ws.close()};
$('end-turn').onclick=()=>send({kind:'endTurn'});
$('plan-mode').onclick=()=>{planningMode=!planningMode;render()};
$('surrender').onclick=()=>{if(confirm('Surrender this match?'))send({kind:'surrender'})};
$('zoom').onchange=updateMapZoom;
window.addEventListener('resize',updateMapZoom);
for(const input of document.querySelectorAll('#overlay-controls input'))input.onchange=render;
function clearInvite(){
  $('invite-token').textContent='';$('own-invite-token').textContent='';$('own-invite').hidden=true;
  $('copy-status').textContent='';$('invite-box').hidden=true;
}
$('hide-invite').onclick=clearInvite;
async function copyInvitation(own=false){
  const token=$(own?'own-invite-token':'invite-token').textContent;
  if(!token)return;
  const text='Generals\n'+location.origin+'/game\nRoom: '+$('invite-room').textContent+'\nPlayer token: '+token;
  try{await navigator.clipboard.writeText(text);$('copy-status').textContent='Copied. Keep these details private.'}
  catch{$('copy-status').textContent='Copy the room name and token manually.'}
}
$('copy-invite').onclick=()=>copyInvitation();$('copy-own-invite').onclick=()=>copyInvitation(true);
function showInvite(room,side,token,expiresAt,ownToken){
  clearInvite();
  if(ownToken){$('own-invite-token').textContent=ownToken;$('own-invite').hidden=false;}
  $('invite-title').textContent='Private '+(side===0?'Blue':'White')+' player invitation';
  $('invite-role-label').textContent=(side===0?'Blue':'White')+' player token'+(Number.isFinite(expiresAt)?' (expires '+new Date(expiresAt).toLocaleString()+')':'');
  $('invite-room').textContent=room;$('invite-token').textContent=token;$('invite-box').hidden=false;
}
$('admin-form').onsubmit=e=>e.preventDefault();
async function admin(action){
  delete $('admin-result').dataset.result;
  const key=hostedOwner?'':$('admin-key').value.trim(),room=$('admin-room').value.trim()||$('room').value.trim(),side=Number($('admin-side').value);
  if(!hostedOwner&&!key){$('admin-result').textContent='Enter the setup key.';return}
  if(action!=='cleanup'&&!/^[a-zA-Z0-9_-]{1,64}$/.test(room)){$('admin-result').textContent='Enter a room name.';return}
  if(action==='delete'&&!confirm('Delete this room and its saved match?'))return;
  if(action==='revoke'&&!confirm('Revoke this player token and disconnect that player?'))return;
  if(action==='rotate'&&!confirm('Rotate the player token and disconnect the previous token holder?'))return;
  if(action==='cleanup'&&!confirm('Delete expired rooms and abandon expired reservations?'))return;
  const buttons=['rotate','revoke','delete-room','cleanup'];for(const id of buttons)$(id).disabled=true;
  try{
    const endpoint=action==='cleanup'?'/rooms/cleanup':action==='delete'?'/rooms/'+encodeURIComponent(room):'/rooms/'+encodeURIComponent(room)+'/roles/'+side+'/'+action;
    const response=await fetch(endpoint,{method:action==='delete'?'DELETE':'POST',headers:hostedOwner?{}:{Authorization:'Bearer '+key}});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Administration failed');
    if(action==='rotate'){
      if(typeof result.token!=='string')throw Error('Unexpected token response');
      showInvite(room,side,result.token,result.expiresAt);
      $('admin-result').textContent='Replacement token created. Share it privately.';
    }else{
      if($('invite-room').textContent===room&&action!=='cleanup'){clearInvite()}
      $('admin-result').textContent=action==='revoke'?'Player token revoked.':action==='delete'?'Room deleted.':'Expired rooms cleaned.';
    }
    $('admin-result').dataset.result=action;
  }catch(error){$('admin-result').textContent=messageFor(error.message)}
  finally{if(!hostedOwner)$('admin-key').value='';for(const id of buttons)$(id).disabled=false}
}
$('rotate').onclick=()=>admin('rotate');$('revoke').onclick=()=>admin('revoke');$('delete-room').onclick=()=>admin('delete');$('cleanup').onclick=()=>admin('cleanup');

function preset(level){
  const options={'fog_of_war':true,'fire':level!=='Beginner','line_of_sight_blocking':level==='Advanced','live_off_land':level!=='Beginner','dissent':level==='Advanced','advanced_victory':false,'city_based_supply':false};
  if(level==='Custom')return;
  for(const input of document.querySelectorAll('[data-option]'))input.checked=options[input.dataset.option];
}
$('experience').onchange=()=>preset($('experience').value);
for(const input of document.querySelectorAll('[data-option]'))input.onchange=()=>{$('experience').value='Custom'};
$('create-form').onsubmit=async e=>{
  e.preventDefault();$('error').textContent='';$('create').disabled=true;
  const options={map_size:$('map-size').value,location:$('location').value,factions:[$('faction0').value,$('faction1').value]};
  for(const input of document.querySelectorAll('[data-option]'))options[input.dataset.option]=input.checked;
  try{
    const response=await fetch('/rooms',{method:'POST',headers:{...(hostedOwner?{}:{Authorization:'Bearer '+$('setup-key').value}),'Content-Type':'application/json'},body:JSON.stringify({options})});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Unable to create room');
    if(typeof result.room!=='string'||!Array.isArray(result.tokens)||result.tokens.length!==2)throw Error('Unexpected room response');
    $('room').value=result.room;$('token').value=result.tokens[0];
    showInvite(result.room,1,result.tokens[1],undefined,result.tokens[0]);$('admin-room').value=result.room;
    if(!hostedOwner)$('setup-key').value='';connect();
  }catch(error){$('error').textContent=messageFor(error.message)}finally{$('create').disabled=false}
};
document.addEventListener('keydown',e=>{
  const active=document.activeElement;
  if(!frame||!connected||['SELECT','TEXTAREA'].includes(active?.tagName)||active?.isContentEditable||
    (active?.tagName==='INPUT'&&!['checkbox','radio','button'].includes(active.type)))return;
  if(/^[1-9]$/.test(e.key)){const u=frame.view.own[Number(e.key)-1];if(u){e.preventDefault();selectUnit(u.id)}return}
  const overlayKeys={a:'overlay-sight',r:'overlay-units',m:'overlay-moves',g:'overlay-supply'};
  const overlay=overlayKeys[e.key.toLowerCase()];
  if(overlay&&!$(overlay).closest('label').hidden){e.preventDefault();$(overlay).checked=!$(overlay).checked;render();return}
  if(!canAct())return;
  if(e.code==='Space'){if(document.activeElement?.tagName==='BUTTON'&&!document.activeElement.classList.contains('tile'))return;e.preventDefault();send({kind:'endTurn'});return}
  const names={p:'pillage',s:'sack',c:'capture',f:'start_fire'};
  const action=names[e.key.toLowerCase()];
  if(action){const command=frame.view.actions.find(a=>a.kind==='unitAction'&&a.unitId===selected&&a.action===action);if(command){e.preventDefault();send(command)}}
});
// For the browser regression harness, exposes only the private projection the
// authenticated browser already received. No full engine or secret exists here.
Object.defineProperty(window,'generalsFrame',{get:()=>frame});
