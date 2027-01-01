import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreCompactMatch} from './generated.mjs';

test('seed42 small city-supply game survives final army disbandment and reaches original natural victory',{timeout:180000},()=>{
  // Captured accepted commands from two real workerd clients, not invented
  // game state. Before the fix, action 104 threw during city supply.
  const accepted=JSON.parse(readFileSync(new URL('./fixtures/last-army-supply.json',import.meta.url),'utf8'));
  const options={map_size:'small',factions:['mongols','carthage'],location:'black_forest',
    city_based_supply:true,advanced_victory:true,fire:true};
  const match=createMatch(42,options,{recordTrace:false,compactTurns:true});
  for(const {side,command} of accepted)match.perform(side,command);
  assert.equal(match.log.length,103);assert.equal(match.observe(0).own.length,1);assert.equal(match.observe(1).own.length,1);
  match.perform(1,{kind:'endTurn'});
  assert.equal(match.log.length,104);assert.deepEqual(match.observe(0).will,[0,16.78993751653675]);
  assert.equal(match.observe(0).own.length,0);assert.equal(match.observe(1).own.length,1);
  // Final army disbanded during resolution: victory must already be terminal,
  // not require the player with zero armies to press End turn.
  assert.equal(match.observe(0).winner,1);assert.equal(match.observe(1).winner,1);
  for(const side of [0,1]){
    assert.deepEqual(match.observe(side).actions,[]);
    assert.throws(()=>match.perform(side,{kind:'endTurn'}),/game-over/);
  }
  assert.ok(match.completedTurns.length>0);
  const restored=restoreCompactMatch(42,options,match.log,match.completedTurns,{recordTrace:false,compactTurns:true});
  assert.deepEqual(restored.snapshot(),match.snapshot());
  for(const side of [0,1])assert.deepEqual(restored.observe(side),match.observe(side));
  assert.equal(restored.log.length,104);
});
