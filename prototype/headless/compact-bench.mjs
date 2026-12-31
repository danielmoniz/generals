import assert from 'node:assert/strict';
import {createMatch,restoreMatch,restoreCompactMatch} from './generated.mjs';
import {playCompactTurn} from './compact-play.mjs';

const runtime={recordTrace:false,compactTurns:true};
const fixtures=[
  {seed:42,options:{fire:true},turns:10},
  {seed:17,options:{fire:false},turns:8},
  {seed:314,options:{fire:true,factions:['aztecs','carthage'],map_size:'small'},turns:6},
];
const results=[];
for(const {seed,options,turns} of fixtures){
  const game=createMatch(seed,options,runtime);
  let retreatMoves=0,unitActions=0;
  for(let turn=0;turn<turns;turn++){
    const result=playCompactTurn(game,turn%2,{mixed:true,edit:true});
    retreatMoves+=result.retreatMoves;unitActions+=result.actions;
    if(game.snapshot().winner!==null)break;
  }
  assert(!game.compactFailure);
  const chronologicalStarted=performance.now();
  const chronological=restoreMatch(seed,options,game.log,{recordTrace:false});
  const chronologicalMs=Math.round(performance.now()-chronologicalStarted);
  const compactStarted=performance.now();
  const compact=restoreCompactMatch(seed,options,game.log,game.completedTurns,runtime);
  const compactMs=Math.round(performance.now()-compactStarted);
  assert.deepEqual(compact.snapshot(),chronological.snapshot());
  for(const side of [0,1])assert.deepEqual(compact.observe(side),chronological.observe(side));
  if(compact.snapshot().winner===null){
    const side=compact.snapshot().side;
    for(const match of [compact,chronological])playCompactTurn(match,side,{mixed:true});
    assert.deepEqual(compact.snapshot(),chronological.snapshot());
    for(const s of [0,1])assert.deepEqual(compact.observe(s),chronological.observe(s));
  }
  const result={seed,map:options.map_size||'tiny',fire:options.fire,
    completedTurns:game.completedTurns.length,acceptedEvents:game.log.length,
    retreatMoves,unitActions,chronologicalMs,compactMs,
    speedupPercent:Math.round(100*(1-compactMs/chronologicalMs))};
  results.push(result);console.log(JSON.stringify(result));
}
console.table(results);
