import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreDomainMatch,restoreCompactMatch,restoreMatch} from './generated.mjs';
const seed=42,options={fog_of_war:false,fire:false};
const runtime={recordTrace:false,compactTurns:true};
const id='side0_number0';
const unit=m=>m.observe(0).own.find(u=>u.id===id);
const order=(m,kind,x,y)=>m.perform(0,{kind,unitId:id,target:{x,y}});
const end=(m,side)=>m.perform(side,{kind:'endTurn'});
function nearEnemy(m){
  order(m,'planMove',14,0);end(m,0);end(m,1);
  assert.deepEqual(unit(m).at,{x:7,y:1});
}
function same(a,b){
  assert.deepEqual(a.snapshot(),b.snapshot());
  for(const side of [0,1])assert.deepEqual(a.observe(side,true),b.observe(side,true));
}
test('actual queued bypass stops at the enemy perimeter, and next turn can continue from adjacent',()=>{
  const m=createMatch(seed,options,runtime);nearEnemy(m);
  const cp=m.exportDomainCheckpoint();
  // Pinned late-master candidate renders every point in turn one and actually
  // reaches (11,2) that turn. The old influence rule stops at (12,2).
  order(m,'planMove',12,2);order(m,'queueMove',11,2);
  const planned=unit(m);
  assert.deepEqual(planned.plannedThisTurn.at(-1),{x:12,y:2});
  assert.deepEqual(planned.plannedTurns.at(-1),{x:11,y:2,turn:2});
  assert.deepEqual(m.observe(0),m.observe(0,true));
  assert.throws(()=>order(m,'planMove',-1,2),/invalid-action/);
  end(m,0);
  assert.deepEqual(m.snapshot().units.find(u=>u.id===id).at,{x:12,y:2});
  end(m,1);
  assert.deepEqual(unit(m).plannedThisTurn,[{x:11,y:2}]);
  end(m,0);
  assert.deepEqual(m.snapshot().units.find(u=>u.id===id).at,{x:11,y:2});
  same(m,restoreMatch(seed,options,m.log,runtime));
  same(m,restoreCompactMatch(seed,options,m.log,m.completedTurns,runtime));
  same(m,restoreDomainMatch(seed,options,m.log,m.completedTurns,cp,runtime));
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,{...cp,rulesHash:'previous'},runtime),/domain-metadata/);
});
test('targeted enemy can be directly reached and engaged from non-adjacent starting point',()=>{
  const m=createMatch(seed,options,runtime);nearEnemy(m);
  order(m,'planMove',13,2);
  assert.deepEqual(unit(m).plannedThisTurn.at(-1),{x:13,y:2});
  end(m,0);
  const snapshot=m.snapshot();
  assert.deepEqual(snapshot.units.find(u=>u.id===id).at,{x:13,y:2});
  // This fixture resolves the battle immediately on the same half-turn.
  assert(m.observe(0).recentBattles.some(b=>b.at.x===13&&b.at.y===2&&b.winner===0));
});
