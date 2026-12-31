import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch} from './generated.mjs';

if (!process.argv[2]) throw Error('Usage: node planning-parity.mjs <browser-planning-probe output>');
const fixture=JSON.parse(readFileSync(process.argv[2]));
const match=createMatch(fixture.seed);
assert.deepEqual(match.observe(0),fixture.initialView);
for(const {side,command,path} of fixture.actions){
  match.perform(side,command);
  if(path){
    assert.deepEqual(match.observe(side).own.find(u=>u.id===command.unitId).plannedPath,path);
  }
}
assert.deepEqual(match.trace,fixture.trace);
assert.equal(match.observe(0).winner,fixture.winner);
assert.equal(match.observe(1).winner,fixture.winner);
const restored=restoreMatch(fixture.seed,{},match.log);
assert.deepEqual(restored.snapshot(),match.snapshot());
for(const side of [0,1]) assert.deepEqual(restored.observe(side),match.observe(side));
console.log('Legacy browser and headless: exact initial view, five planned/queued/cleared paths,',match.trace.length,'half-turn checkpoints, inactive surrender and replay');
