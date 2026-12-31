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
  assert.equal(fire.trace.length,17);
  assert.equal(dry.trace.length,15);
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
});
