import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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

test('a newly queued attack does not yet remove the perimeter for another unit in the same movement phase',()=>{
  const m=createMatch(seed,options,runtime);
  const pass='side0_number1';
  const plan=(side,unitId,kind,x,y)=>m.perform(side,{kind,unitId,target:{x,y}});
  plan(0,id,'planMove',14,0);plan(0,pass,'planMove',14,0);end(m,0);
  // The Romans stack at (13,2), so the attack resolves in their favor;
  // the point tested here is movement phase, not victory or damage rules.
  for(const u of m.observe(1).own){
    if(u.at.x!==13||u.at.y!==2)plan(1,u.id,'planMove',13,2);
  }
  end(m,1);
  plan(0,id,'planMove',13,2);
  plan(0,pass,'planMove',12,2);plan(0,pass,'queueMove',11,2);
  const own=m.observe(0).own;
  assert.deepEqual(own.find(u=>u.id===id).plannedThisTurn.at(-1),{x:13,y:2});
  assert.deepEqual(own.find(u=>u.id===pass).plannedTurns.at(-1),{x:11,y:2,turn:2});
  end(m,0);
  assert(m.observe(0).recentBattles.some(b=>b.at.x===13&&b.at.y===2));
  assert.deepEqual(m.snapshot().units.find(u=>u.id===pass).at,{x:12,y:2});
});

test('an already-engaged army lets an unrelated, non-adjacent unit cross the perimeter in one turn',()=>{
  const f=JSON.parse(readFileSync(new URL('./fixtures/empty-battle-after-retreat.json',import.meta.url)));
  const m=createMatch(f.seed,{...f.options,fog_of_war:false},runtime);
  // Reuse actual battle fixture, omitting the first defender's order so it
  // remains an independent unit outside the perimeter, not in battle itself.
  for(const [i,{side,command}] of f.events.entries()){
    if(i>29)break;
    if(i!==14)m.perform(side,command);
  }
  assert.deepEqual(unit(m).at,{x:4,y:3});
  assert(!unit(m).battle);
  assert(m.snapshot().battles.some(b=>b.at.x===7&&b.at.y===4&&b.attackers.length>0));
  order(m,'planMove',7,3);order(m,'queueMove',8,3);
  const planned=unit(m);
  assert(planned.plannedThisTurn.some(p=>p.x===7&&p.y===3));
  assert.deepEqual(planned.plannedThisTurn.at(-1),{x:8,y:3});
  end(m,0);
  assert.deepEqual(m.snapshot().units.find(u=>u.id===id).at,{x:8,y:3});
});

test('fog does not disclose a hidden perimeter in preview, but movement encounters it at execution',()=>{
  const m=createMatch(seed,{...options,fog_of_war:true},runtime);nearEnemy(m);
  assert.deepEqual(m.observe(0).enemies,[]);
  order(m,'planMove',12,2);order(m,'queueMove',11,2);
  const p=unit(m);
  assert.deepEqual(p.plannedThisTurn.at(-1),{x:11,y:2});
  assert(p.plannedTurns.every(t=>t.turn===1));
  assert.deepEqual(m.observe(0).enemies,[]);
  end(m,0);
  assert.deepEqual(m.snapshot().units.find(u=>u.id===id).at,{x:12,y:2});
});
