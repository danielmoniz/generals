import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch} from './generated.mjs';
import {playTurn} from './selfplay.mjs';

test('headless observations and actions are isolated between sides and matches',()=>{
  const a=createMatch(42),b=createMatch(43);
  const bOriginal=b.observe(0);
  const p0=a.observe(0),p1=a.observe(1);
  assert(p0.actions.length>1);
  assert.equal(p1.actions.length,0);
  assert.equal(p1.enemies.length,0);
  assert(p0.own.every(u=>u.side===0));
  assert(p1.own.every(u=>u.side===1));
  assert(p0.enemies.every(e=>e.side===1&&!Object.hasOwn(e,'plannedTarget')&&!Object.hasOwn(e,'supply')));
  assert(p1.terrain.every(row=>row.every(t=>!t.visible&&!Object.hasOwn(t,'fire'))));
  assert.throws(()=>a.perform(1,{kind:'endTurn'}),/wrong-turn/);
  assert.throws(()=>a.perform(0,{kind:'move',unitId:p1.own[0].id,target:{x:0,y:0}}),/invalid-action/);
  assert.throws(()=>a.perform(0,{kind:'endTurn',side:1}),/invalid-action/);
  playTurn(a,0,true);
  assert.deepEqual(b.observe(0),bOriginal);
  assert.equal(a.observe(0).enemies.length,0);
  assert.equal(a.observe(0).actions.length,0);
  assert(a.observe(1).actions.length>1);
});

test('seed 42 self-play with and without fire reaches natural victory; replay continuation agrees',()=>{
  const fire=createMatch(42,{fire:true}), dry=createMatch(42,{fire:false});
  let restored;
  for(let i=0;i<14;i++){
    const side=i%2;
    if(fire.observe(side).winner===null)playTurn(fire,side,i<2);
    if(dry.observe(side).winner===null)playTurn(dry,side,false);
    if(i===2){
      restored=restoreMatch(42,{fire:true},fire.log);
      assert.deepEqual(restored.snapshot(),fire.snapshot());
      assert.deepEqual(restored.observe(0),fire.observe(0));
      assert.deepEqual(restored.observe(1),fire.observe(1));
    } else if(restored&&restored.observe(side).winner===null)playTurn(restored,side,i<2);
    if(restored)assert.deepEqual(restored.snapshot(),fire.snapshot());
    if(fire.observe(side).winner!==null&&dry.observe(side).winner!==null)break;
  }
  assert.equal(fire.snapshot().winner,1);
  assert.equal(dry.snapshot().winner,1);
  // Victory is emitted on the half-turn that crosses the ratio; no empty
  // extra turn for the losing player. Keep RNG counts and surviving model.
  assert.equal(fire.trace.length,15);
  assert.equal(dry.trace.length,13);
  assert.equal(fire.log.length,38);
  assert.equal(dry.log.length,31);
  for(const match of [fire,dry]){
    assert.ok(match.snapshot().will[1]>3*match.snapshot().will[0]);
    assert.ok(match.observe(1).own.length>0,'terminal projection retains survivors');
    for(const side of [0,1]){
      assert.deepEqual(match.observe(side).actions,[]);
      assert.equal(match.observe(side).capabilities.surrender,false);
      assert.throws(()=>match.perform(side,{kind:'endTurn'}),/game-over/);
    }
  }
  assert.equal(fire.snapshot().rng.count,40);
  assert.equal(dry.snapshot().rng.count,10);
  assert.deepEqual(fire.trace,restored.trace);
  assert.throws(()=>fire.perform(0,{kind:'endTurn'}),/game-over/);
});

test('reject unrecognized game settings and preserve disabled Siege',()=>{
  assert.throws(()=>createMatch(42,{terrain:[]}),/unsupported-option/);
  assert.throws(()=>createMatch(42,{map_size:'invalid'}),/invalid-map-size/);
  assert.throws(()=>createMatch(42,{factions:['__proto__','romans']}),/invalid-factions/);
  assert.throws(()=>createMatch(42,{factions:['chinese','romans']}),/invalid-factions/);
  assert.throws(()=>createMatch(42,{siege:true}),/siege-disabled/);
  assert.throws(()=>createMatch(42,{location:'northern_ontario'}),/invalid-location/);
  assert.throws(()=>createMatch(42,{location:'idaho'}),/invalid-location/);
});

test('legacy long-path, queued waypoint, clear and surrender commands are validated and replayable',()=>{
  const match=createMatch(42);
  const p0=match.observe(0),p1=match.observe(1);
  const id=p0.own[0].id, hiddenId=p1.own[0].id;
  const own=()=>match.observe(0).own.find(u=>u.id===id);
  const plan={kind:'planMove',unitId:id,target:{x:12,y:3}};
  const queue={kind:'queueMove',unitId:id,target:{x:14,y:4}};
  assert(own().canPlan);
  assert(!own().canQueue);
  assert(!p0.actions.some(a=>a.kind==='move'&&a.unitId===id&&a.target.x===12&&a.target.y===3));
  assert.throws(()=>match.perform(0,queue),/invalid-action/);
  assert.throws(()=>match.perform(1,{...plan,unitId:hiddenId}),/wrong-turn/);
  assert.throws(()=>match.perform(0,{...plan,unitId:hiddenId}),/invalid-action/);

  match.perform(0,plan);
  const prefix=own().plannedPath;
  assert(prefix.length>own().maxMovement);
  assert.deepEqual(prefix.at(-1),plan.target);
  assert(own().canQueue);
  const before=match.snapshot();
  for(const invalid of [
    {...plan,target:{x:0,y:2}}, // cannot silently clear an existing path
    {...plan,target:{x:-1,y:0}},
    {...plan,target:{x:99,y:0}},
    {...plan,target:{x:1.5,y:0}},
    {...plan,target:{x:'12',y:3}},
    {...queue,target:{x:13,y:5}}, // impassable known geography
    {...queue,target:{x:14,y:4,side:1}},
    {...queue,unitId:hiddenId},
    {...plan,side:1},
  ]) {
    assert.throws(()=>match.perform(0,invalid),/invalid-action/);
    assert.deepEqual(match.snapshot(),before);
  }
  match.perform(0,queue);
  assert.deepEqual(own().plannedPath.slice(0,prefix.length),prefix);
  assert.deepEqual(own().plannedPath.at(-1),queue.target);
  assert(!match.observe(1).enemies.some(e=>e.id===id));
  match.perform(0,{kind:'clearMove',unitId:id});
  assert.equal(own().plannedPath.length,0);
  assert.equal(own().plannedTarget,null);
  match.perform(0,plan);
  match.perform(0,queue);
  match.perform(0,{kind:'endTurn'});
  const traveled=match.observe(0).own.find(u=>u.id===id);
  assert.notDeepEqual(traveled.at,p0.own[0].at);
  assert(traveled.plannedPath.length>0);
  assert(traveled.plannedPath.length<prefix.length+3);

  // Inactive player can concede exactly as in the original multiplayer.
  assert.equal(match.observe(0).capabilities.surrender,true);
  assert.throws(()=>match.perform(0,{kind:'surrender',side:1}),/invalid-action/);
  match.perform(0,{kind:'surrender'});
  assert.equal(match.observe(0).winner,1);
  assert.equal(match.observe(1).winner,1);
  assert.equal(match.observe(0).capabilities.surrender,false);
  assert.throws(()=>match.perform(1,{kind:'surrender'}),/game-over/);
  const restored=restoreMatch(42,{},match.log);
  assert.deepEqual(restored.snapshot(),match.snapshot());
  assert.deepEqual(restored.observe(0),match.observe(0));
  assert.deepEqual(restored.observe(1),match.observe(1));
});

test('public geometry is consistent while hidden dynamic fields and plans are withheld',()=>{
  const match=createMatch(42);
  const [a,b]=[match.observe(0),match.observe(1)];
  assert.deepEqual(a.factions,b.factions);
  assert.deepEqual(a.ground,b.ground);
  assert(a.terrain.some(column=>column.some(tile=>tile.roadSprite?.startsWith('spr_road_'))));
  const staticFields=t=>({type:t.type,name:t.name,height:t.height,passable:t.passable,
    road:t.road,roadSprite:t.roadSprite,supplyRoute:t.supplyRoute});
  for(let x=0;x<a.size.width;x++)for(let y=0;y<a.size.height;y++){
    const aTile=a.terrain[x][y],bTile=b.terrain[x][y];
    assert.deepEqual(staticFields(aTile),staticFields(bTile));
    assert(Number.isFinite(aTile.height));
    assert.equal(bTile.visible,false);
    for(const key of ['owner','fire','ruined','pillaged','burned','sacked','supply','population']){
      assert(!Object.hasOwn(bTile,key));
    }
  }
  assert(a.own.every(u=>u.sprite&&u.maxSupply>0&&u.plannedPath.length===0));
  const ignition=a.actions.find(action=>action.kind==='unitAction'&&action.action==='start_fire');
  assert(ignition);
  const at=a.own.find(u=>u.id===ignition.unitId).at;
  const hiddenBefore=b.terrain[at.x][at.y];
  match.perform(0,ignition);
  assert.equal(match.observe(0).terrain[at.x][at.y].fire,true);
  assert.deepEqual(match.observe(1).terrain[at.x][at.y],hiddenBefore);
});

test('room can opt out of diagnostic checkpoint retention without changing rules',()=>{
  const regular=createMatch(42),compact=createMatch(42,{}, {recordTrace:false});
  assert.equal(compact.trace.length,0);
  playTurn(regular,0,false);
  playTurn(compact,0,false);
  assert.deepEqual(compact.snapshot(),regular.snapshot());
  assert.equal(compact.trace.length,0);
  const restored=restoreMatch(42,{},compact.log,{recordTrace:false});
  assert.deepEqual(restored.snapshot(),compact.snapshot());
  assert.deepEqual(restored.observe(1),compact.observe(1));
  assert.equal(restored.trace.length,0);
});

test('original overlays expose only current player-visible points and do not change shared rules',()=>{
  const m=createMatch(314,{factions:['aztecs','carthage'],city_based_supply:true});
  let supply=0,enemyMoves=0,retreatBlocks=0;
  for(let turn=0;turn<18&&m.observe(0).winner===null;turn++){
    const side=m.observe(0).turn;
    for(const viewer of [0,1]){
      const before=m.snapshot(),view=m.observe(viewer),after=m.snapshot();
      assert.deepEqual(after,before,'overlay observation must not mutate normalized rules state');
      const o=view.overlays;
      assert.equal(o.citySupplyEnabled,true);
      assert.ok(o.enemyMoves.every(a=>view.terrain[a.at.x][a.at.y].visible));
      assert.ok(o.retreatBlocks.every(a=>view.terrain[a.at.x][a.at.y].visible));
      assert.ok(o.supplyReach.every(p=>view.terrain[p.x][p.y].visible));
      if(viewer!==side){assert.deepEqual(o.enemyMoves,[]);assert.deepEqual(o.retreatBlocks,[]);assert.deepEqual(o.supplyReach,[]);}
      supply+=o.supplyReach.length;enemyMoves+=o.enemyMoves.length;retreatBlocks+=o.retreatBlocks.length;
    }
    playTurn(m,side,turn<2);
  }
  assert.notEqual(m.observe(0).winner,null);assert.ok(supply>0);assert.ok(enemyMoves>0);
  const restored=restoreMatch(314,{factions:['aztecs','carthage'],city_based_supply:true},m.log);
  assert.deepEqual(restored.snapshot(),m.snapshot());assert.deepEqual(restored.observe(0),m.observe(0));assert.deepEqual(restored.observe(1),m.observe(1));
  console.log(JSON.stringify({supplyOverlayPoints:supply,visibleEnemyArrows:enemyMoves,visibleRetreatBlocks:retreatBlocks}));
});
