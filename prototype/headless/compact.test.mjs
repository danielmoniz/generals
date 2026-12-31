import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreMatch,restoreCompactMatch} from './generated.mjs';
import {playCompactTurn} from './compact-play.mjs';

const settings={recordTrace:true,compactTurns:true};
function equalMatch(a,b){
  assert.deepEqual(a.snapshot(),b.snapshot());
  for(const side of [0,1])assert.deepEqual(a.observe(side),b.observe(side));
  assert.deepEqual(a.log,b.log);
}

test('legacy completed-turn payload preserves queue/clear, mixed fire action, live suffix, continuation and surrender',()=>{
  const original=createMatch(42,{},settings);
  const view=original.observe(0),id=view.own[0].id;
  const plan={kind:'planMove',unitId:id,target:{x:12,y:3}},queue={kind:'queueMove',unitId:id,target:{x:14,y:4}};
  for(const command of [plan,queue,{kind:'clearMove',unitId:id},plan,queue])original.perform(0,command);
  const ignition=original.observe(0).actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');
  assert(ignition);original.perform(0,ignition);
  original.perform(0,{kind:'endTurn'});
  const move=original.observe(1).actions.find(a=>a.kind==='move');
  assert(move);original.perform(1,move);
  assert.equal(original.completedTurns.length,1);
  assert.equal(original.completedTurns[0].throughSeq,7);
  const copy=restoreCompactMatch(42,{},original.log,original.completedTurns,settings);
  equalMatch(copy,original);
  assert.deepEqual(copy.trace,original.trace);
  for(const m of [copy,original])m.perform(1,{kind:'endTurn'});
  equalMatch(copy,original);
  assert.deepEqual(copy.trace,original.trace);
  assert.deepEqual(copy.completedTurns,original.completedTurns);
  // Surrender is an accepted live event after the last completed turn.
  for(const m of [copy,original])m.perform(1,{kind:'surrender'});
  assert.equal(original.snapshot().winner,0);
  equalMatch(copy,original);
  equalMatch(restoreCompactMatch(42,{},original.log,original.completedTurns,settings),original);
});

test('bad checkpoints reject and full accepted log is independently replayable',()=>{
  const original=createMatch(42,{},settings);
  const view=original.observe(0),id=view.own[0].id;
  original.perform(0,{kind:'planMove',unitId:id,target:{x:12,y:3}});
  original.perform(0,{kind:'endTurn'});
  const record=original.completedTurns[0];
  const corrupt=[
    {...record,digest:'corrupt'},
    {...record,throughSeq:1},
    {...record,side:1},
    {...record,payload:{actions:[],moves:{}}},
  ];
  const invalidPath=JSON.parse(JSON.stringify(record));
  invalidPath.payload.moves[id].move_target_path_list=[{x:-1,y:3}];
  corrupt.push(invalidPath);
  // Valid-looking altered coordinates are caught by the reconstructed state digest.
  const changed=JSON.parse(JSON.stringify(record));
  changed.payload.moves[id].move_target_path_list=[{x:1,y:2}];
  corrupt.push(changed);
  for(const invalid of corrupt)assert.throws(
    ()=>restoreCompactMatch(42,{},original.log,[invalid],settings),
    /invalid-compact-turn|compact-checkpoint-mismatch/);
  const fallback=restoreMatch(42,{},original.log,{recordTrace:false,compactTurns:true});
  equalMatch(fallback,original);
  assert.equal(fallback.trace.length,0);
  assert.deepEqual(fallback.completedTurns,original.completedTurns);
  assert.equal(createMatch(42).completedTurns.length,0);
});

test('mixed-order repeated movement edits produce actual retreats, and compact replay continues exactly',()=>{
  const options={fire:true};
  const original=createMatch(42,options,settings);
  let retreatMoves=0,unitActions=0;
  for(let i=0;i<10;i++){
    const result=playCompactTurn(original,i%2,{mixed:true,edit:true});
    retreatMoves+=result.retreatMoves;unitActions+=result.actions;
    if(original.snapshot().winner!==null)break;
  }
  assert(retreatMoves>0,'fixture must contain actual retreat movement');
  assert(unitActions>0);
  assert(original.observe(0).recentBattles.length+original.observe(1).recentBattles.length>0);
  assert(original.log.length>=80,'fixture includes redundant movement editing');
  assert.equal(original.compactFailure,false);
  const compact=restoreCompactMatch(42,options,original.log,original.completedTurns,settings);
  const chronological=restoreMatch(42,options,original.log,settings);
  equalMatch(compact,chronological);
  assert.deepEqual(compact.trace,chronological.trace);
  if(compact.snapshot().winner===null){
    const side=compact.snapshot().side;
    playCompactTurn(compact,side,{mixed:true});
    playCompactTurn(chronological,side,{mixed:true});
    equalMatch(compact,chronological);
  }
  console.log('Actual retreats:',retreatMoves,'; unit actions:',unitActions,'; accepted events:',original.log.length);
});
