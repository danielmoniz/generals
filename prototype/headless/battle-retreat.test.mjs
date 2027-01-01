import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreCompactMatch,restoreMatch} from './generated.mjs';

test('same-turn retreat and re-entry retain battle membership for resolution',()=>{
  // Synthetic deterministic 38-command reproducer: all four defenders
  // queue retreat paths crossing their original battle again. Deferred removal
  // must not erase the new memberships. This is not a live player trace.
  const {seed,options,events,failed}=JSON.parse(readFileSync(new URL('./fixtures/empty-battle-after-retreat.json',import.meta.url)));
  const runtime={recordTrace:false,compactTurns:true};
  const m=createMatch(seed,options,runtime);
  for(const {side,command} of events)m.perform(side,command);
  const before=m.snapshot();
  assert.equal(before.battles.length,1);
  assert.equal(before.battles[0].defenders.length,4);
  assert.equal(before.battles[0].attackers.length,2);
  m.perform(failed.side,failed.command);
  const after=m.snapshot();
  assert.equal(after.battles.length,0);
  assert(after.units.every(unit=>!unit.battle));
  assert.equal(after.winner,1);
  assert.deepEqual(after.units.map(u=>u.id),['side1_number1','side1_number2']);
  const report=m.observe(0).recentBattles.at(-1);
  assert.equal(report.winner,1);
  assert.equal(report.ownUpdates.filter(u=>u.event==='retreated').length,4);
  assert.equal(report.ownUpdates.filter(u=>u.event==='killed').length,4);
  for(const side of [0,1])assert.deepEqual(m.observe(side),m.observe(side,true));
  const copy=restoreCompactMatch(seed,options,m.log,m.completedTurns,runtime);
  const full=restoreMatch(seed,options,m.log,runtime);
  for(const restored of [copy,full]){
    assert.deepEqual(restored.snapshot(),after);
    for(const side of [0,1])assert.deepEqual(restored.observe(side),m.observe(side));
  }
});
