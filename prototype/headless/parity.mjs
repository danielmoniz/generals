import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch} from './generated.mjs';
const directory=process.argv[2];
if (!directory) throw Error('Usage: node parity.mjs <browser-sync-probe output directory>');
for(const mode of ['no-fire','fire']) {
  const browser=JSON.parse(readFileSync(join(directory,mode+'-movement.json')));
  const options={fire:mode==='fire'};
  const started=performance.now();
  const match=createMatch(browser.seed,options);
  assert.deepEqual(match.trace[0],browser.trace[0].state);
  for(let i=0;i<browser.turns;i++){
    const side=i%2;
    for(const action of browser.actions.filter(a=>a.turn===i)){
      if(action.action) match.perform(side,{kind:'unitAction',unitId:action.id,action:action.action});
      else for(const move of action.moves)match.perform(side,{kind:'move',unitId:move.id,target:move.to});
    }
    match.perform(side,{kind:'endTurn'});
    if(match.observe(side).winner!==null)break;
  }
  assert.deepEqual(match.trace,browser.trace.map(t=>t.state));
  const ms=Math.round(performance.now()-started);
  const restored=restoreMatch(browser.seed,options,match.log);
  assert.deepEqual(restored.snapshot(),match.snapshot());
  assert.deepEqual(restored.observe(0),match.observe(0));
  assert.deepEqual(restored.observe(1),match.observe(1));
  console.log(mode,match.trace.length,'exact checkpoints,',match.log.length,'actions,',ms,'ms; winner',match.snapshot().winner,'; replay exact');
}
