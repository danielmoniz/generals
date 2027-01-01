import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch,restoreCompactMatch} from './generated.mjs';

// Reproduce the historical 41d6d812 fire-sync bug by deliberately issuing
// legal ignitions in reverse unit-ID order. Never normalize chronological wire actions.
test('reverse unit-ID fire actions preserve chronological wire and later RNG allocation',()=>{
  const seed=42,options={fire:true};
  const match=createMatch(seed,options,{compactTurns:true});
  const first=match.observe(0).actions.filter(a=>a.kind==='unitAction'&&a.action==='start_fire')
    .sort((a,b)=>b.unitId.localeCompare(a.unitId));
  assert.deepEqual(first.map(a=>a.unitId),['side0_number3','side0_number1','side0_number0']);
  for(const action of first){
    assert(match.observe(0).actions.some(a=>JSON.stringify(a)===JSON.stringify(action)));
    match.perform(0,action);
  }
  match.perform(0,{kind:'endTurn'});
  const record=match.completedTurns[0];
  // These are the actual legacy Game.saveOnline fields, not a new wire model.
  const expected=first.map(a=>({action:a.action,unit_id:a.unitId}));
  assert.deepEqual(record.payload.actions,expected);
  assert(record.payload.moves&&Object.keys(record.payload.moves).length===match.observe(0).own.length);
  // The fire entity creation order matters after the next fire-spread pass,
  // even though both peers can still report precisely the same RNG count.
  for(let turn=1;turn<3;turn++)match.perform(turn%2,{kind:'endTurn'});
  const full=restoreMatch(seed,options,match.log);
  const compact=restoreCompactMatch(seed,options,match.log,match.completedTurns);
  for(const replay of [full,compact]){
    assert.deepEqual(replay.snapshot(),match.snapshot());
    assert.deepEqual(replay.trace,match.trace);
    for(const side of [0,1])assert.deepEqual(replay.observe(side),match.observe(side));
  }
  const sorted=structuredClone(record),badLog=structuredClone(match.log);
  sorted.payload.actions.sort((a,b)=>a.unit_id.localeCompare(b.unit_id));
  assert.notDeepEqual(sorted.payload.actions,expected);
  // Sorting just the wire payload disagrees with the trusted chronological log.
  assert.throws(()=>restoreCompactMatch(seed,options,match.log,[sorted]),/invalid-compact-turn/);
  // Simulate historical grouping in both wire and replay event order. The
  // initial post-action checkpoint may match; later fire checkpoints must not.
  badLog.splice(0,first.length,...badLog.slice(0,first.length)
    .sort((a,b)=>a.command.unitId.localeCompare(b.command.unitId)));
  assert.throws(()=>restoreCompactMatch(seed,options,badLog,[sorted,...match.completedTurns.slice(1)]),
    /compact-checkpoint-mismatch/);
  const wrong=restoreMatch(seed,options,badLog);
  const correctState=match.snapshot(),wrongState=wrong.snapshot();
  assert.deepEqual(correctState.rng,wrongState.rng);
  assert.equal(correctState.rng.count,15);
  assert.notDeepEqual(correctState.fires,wrongState.fires);
  const burningAt=(state,x,y)=>state.fires.some(f=>f.at.x===x&&f.at.y===y);
  assert(burningAt(correctState,1,1));
  assert(!burningAt(wrongState,1,1));
  assert(burningAt(wrongState,2,2));
  assert(!burningAt(correctState,2,2));
});
