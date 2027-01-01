import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch} from './generated.mjs';

test('route-only cached observations exactly match fresh legal enumeration, including queue, clear, mixed actions and turns',()=>{
  const options={fire:true,city_based_supply:true},m=createMatch(42,options);
  const verify=()=>{
    for(const side of [0,1]){
      const cached=m.observe(side),fresh=m.observe(side,true);
      assert.deepEqual(cached,fresh);
      for(const u of cached.own)
        assert.deepEqual(u.plannedThisTurn,u.plannedPath.slice(0,u.plannedThisTurn.length));
      assert(cached.enemies.every(u=>!('plannedThisTurn' in u)));
      if(cached.turn!==side)assert(cached.own.every(u=>u.plannedThisTurn.length===0));
    }
  };
  const own=m.observe(0).own[0],plan={kind:'planMove',unitId:own.id,target:{x:12,y:3}},
    queue={kind:'queueMove',unitId:own.id,target:{x:14,y:4}};
  verify();m.perform(0,plan);verify();
  let u=m.observe(0).own.find(u=>u.id===own.id);
  assert(u.plannedThisTurn.length>0&&u.plannedThisTurn.length<u.plannedPath.length);
  m.perform(0,queue);verify();
  // Two units may plan overlapping destinations; editing one must not affect
  // the other's immediate legal move options.
  const other=m.observe(0).own[1],move=m.observe(0).actions.find(a=>a.kind==='move'&&a.unitId===other.id);
  assert(move);m.perform(0,move);verify();
  m.perform(0,{kind:'clearMove',unitId:own.id});verify();
  assert.equal(m.observe(0).own.find(u=>u.id===own.id).plannedThisTurn.length,0);
  const ignition=m.observe(0).actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');
  assert(ignition);m.perform(0,ignition);verify();
  m.perform(0,{kind:'endTurn'});verify();
  for(let turn=0;turn<4;turn++){
    const side=m.observe(0).turn;
    if(m.observe(side).winner!==null)break;
    for(const unit of m.observe(side).own){
      const action=m.observe(side).actions.find(a=>a.kind==='move'&&a.unitId===unit.id);
      if(action){m.perform(side,action);verify();}
    }
    m.perform(side,{kind:'endTurn'});verify();
  }
  const copy=restoreMatch(42,options,m.log);
  assert.deepEqual(copy.snapshot(),m.snapshot());
  for(const side of [0,1])assert.deepEqual(copy.observe(side),m.observe(side));
});
