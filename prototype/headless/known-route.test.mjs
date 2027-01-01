import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreDomainMatch,restoreMatch} from './generated.mjs';
import RoutePlanner from '../../public/src/route_planner.js';
const runtime={recordTrace:false,compactTurns:true};
const check=(m,side,command)=>{
  const view=m.observe(side,true),u=view.own.find(u=>u.id===command.unitId);
  const predicted=RoutePlanner.preview(view.planning,u,command);assert(predicted,JSON.stringify(command));
  m.perform(side,command);
  const updated=m.observe(side,true).own.find(u=>u.id===command.unitId);
  for(const key of ['plannedPath','plannedTurns','plannedTarget','plannedThisTurn'])assert.deepEqual(updated[key],predicted[key],key);
};
const move=(kind,id,x,y)=>({kind,unitId:id,target:{x,y}});
const end=(m,side)=>m.perform(side,{kind:'endTurn'});

test('the same pure known-state solver predicts server paths, queue edits, clears, colors and domain recovery',()=>{
  for(const size of ['tiny','small']){
    const options={map_size:size,fire:false,fog_of_war:true},m=createMatch(42,options,runtime);
    const u=m.observe(0).own[0],id=u.id;
    const first=m.observe(0).actions.find(a=>a.kind==='move'&&a.unitId===id);assert(first);
    check(m,0,first);
    const target=size==='tiny'?{x:12,y:3}:{x:15,y:8};
    check(m,0,{kind:'planMove',unitId:id,target});
    check(m,0,move('queueMove',id,2,2));
    check(m,0,{kind:'clearMove',unitId:id});
    check(m,0,{kind:'planMove',unitId:id,target});
    end(m,0);let cp=m.exportDomainCheckpoint();
    end(m,1);
    let v=m.observe(0);
    for(const a of v.actions.filter(a=>a.kind==='move').slice(0,4))check(m,0,a);
    assert.deepEqual(restoreMatch(42,options,m.log,runtime).snapshot(),m.snapshot());
    const replay=restoreDomainMatch(42,options,m.log,m.completedTurns,cp,runtime);
    assert.deepEqual(replay.observe(0,true),m.observe(0,true));assert.deepEqual(replay.observe(1,true),m.observe(1,true));
  }
});

test('actual established battle retreat and enemy perimeter are jointly predicted using only the player view',()=>{
  const f=JSON.parse(readFileSync(new URL('./fixtures/empty-battle-after-retreat.json',import.meta.url)));
  const m=createMatch(f.seed,{...f.options,fog_of_war:false},runtime);
  for(const [i,{side,command}] of f.events.entries()){
    if(i>29)break;if(i!==14)m.perform(side,command)
  }
  const view=m.observe(0),u=view.own.find(u=>u.battle);
  assert(u?.retreatBlocks.length);
  const legal=view.actions.find(a=>a.kind==='move'&&a.unitId===u.id);assert(legal);
  check(m,0,legal);
  check(m,0,move('planMove','side0_number0',7,3));
  check(m,0,move('queueMove','side0_number0',8,3));
  const after=m.observe(0);assert.deepEqual(after.own.find(u=>u.id==='side0_number0').plannedThisTurn.at(-1),{x:8,y:3});
});

test('two actual worlds differing only in hidden enemy and terrain/fire state have identical known view and prediction',async()=>{
  // The fixture exposes a private mutation ONLY in this test-generated module;
  // production generated.mjs has no such method or extra command.
  const original=readFileSync(new URL('./generated.mjs',import.meta.url),'utf8');
  const source=original.replace('return {exportDomainCheckpoint,importDomainCheckpoint,observe,',
    'return {testMoveHidden(id,x,y){Units.getUnitById(id).at(x,y);Game.flushCaches();invalidateActions();},testHiddenTerrain(x,y,burn){const t=Game.terrain[x][y];burn?t.burn():t.ignite();Game.flushCaches();invalidateActions();},exportDomainCheckpoint,importDomainCheckpoint,observe,');
  assert.notEqual(source,original);
  const {createMatch:testMatch}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  const a=testMatch(42,{fire:true,fog_of_war:true},runtime),
    b=testMatch(42,{fire:true,fog_of_war:true},runtime);
  const before=a.observe(0,true);
  assert.deepEqual(before.enemies,[]);
  b.testMoveHidden('side1_number0',13,1);
  const hiddenTrees=before.terrain.flatMap((row,x)=>row.map((t,y)=>({x,y,t})))
    .filter(p=>!p.t.visible&&!p.t.road&&p.t.type==='Tree');
  assert(hiddenTrees.length>=2);
  b.testHiddenTerrain(hiddenTrees[0].x,hiddenTrees[0].y,true);
  b.testHiddenTerrain(hiddenTrees[1].x,hiddenTrees[1].y,false);
  assert.notDeepEqual(a.snapshot(),b.snapshot());
  assert.deepEqual(a.observe(0,true),b.observe(0,true));
  const command=move('planMove',before.own[0].id,12,3);
  const first=RoutePlanner.preview(a.observe(0).planning,before.own[0],command);
  const second=RoutePlanner.preview(b.observe(0).planning,before.own[0],command);
  assert(first);assert.deepEqual(first,second);
  check(a,0,command);check(b,0,command);
  assert.deepEqual(a.observe(0,true),b.observe(0,true));
  assert.equal(a.observe(1).planning,null);
  assert(a.observe(1).own.every(u=>u.retreatBlocks.length===0));
});

test('a known fire blocks the same local and server route target',()=>{
  const m=createMatch(42,{fire:true,fog_of_war:true},runtime),initial=m.observe(0);
  const fire=initial.actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');assert(fire);
  const at=initial.own.find(u=>u.id===fire.unitId).at;
  m.perform(0,fire);
  const view=m.observe(0),u=view.own.find(u=>u.id!==fire.unitId&&(u.at.x!==at.x||u.at.y!==at.y));
  assert(u);assert(view.planning.fires.some(p=>p.x===at.x&&p.y===at.y));
  const command=move('planMove',u.id,at.x,at.y);
  assert.equal(RoutePlanner.preview(view.planning,u,command),null);
  assert.throws(()=>m.perform(0,command),/invalid-action/);
});
