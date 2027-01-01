import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreDomainMatch,restoreCompactMatch} from './generated.mjs';
import {playTurn} from './selfplay.mjs';
const runtime={recordTrace:false,compactTurns:true};
const exactly=(a,b)=>{assert.deepEqual(a.snapshot(),b.snapshot());assert.deepEqual(a.log,b.log);for(const side of [0,1])assert.deepEqual(a.observe(side,true),b.observe(side,true));};

test('explicit completed-turn state and suffix preserve the actual retreat/re-entry fixture, both private views and legal choices',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/empty-battle-after-retreat.json',import.meta.url)));
  const {seed,options,events,failed}=fixture,m=createMatch(seed,options,runtime);
  let previous=null,count=0,activeBattle=false;
  for(const {side,command} of [...events,failed]){
    m.perform(side,command);
    if(command.kind!=='endTurn')continue;
    const record=JSON.parse(JSON.stringify(m.exportDomainCheckpoint()));
    assert(record.throughSeq===m.log.length&&record.version===1);
    assert(Buffer.byteLength(JSON.stringify(record))<786432);
    activeBattle||=m.snapshot().battles.length>0;
    exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,record,runtime),m);
    if(previous)exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,previous,runtime),m);
    previous=record;count++;
  }
  assert(count>=5&&activeBattle);assert.equal(m.snapshot().winner,1);
  exactly(restoreCompactMatch(seed,options,m.log,m.completedTurns,runtime),m);
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,{...previous,rulesHash:'other'},runtime),/domain-metadata/);
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,{...previous,actionDigest:'bad'},runtime),/domain-digest-mismatch/);
});

test('domain checkpoints reject partial-turn snapshots and incompatible or corrupted state',()=>{
  const seed=7,options={map_size:'tiny',location:'test',city_based_supply:true},m=createMatch(seed,options,runtime);
  assert.throws(()=>m.exportDomainCheckpoint(),/domain-boundary/);
  m.perform(0,{kind:'endTurn'});
  const cp=m.exportDomainCheckpoint();
  const corrupt=structuredClone(cp);corrupt.rng.seed++;
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,corrupt,runtime),/domain-digest-mismatch/);
  const corruptFields=structuredClone(cp);corruptFields.game.surprise='unexpected';
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,corruptFields,runtime),/domain-fields/);
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,[],cp,runtime),/domain-compact-prefix/);
  const v=m.observe(1);const move=v.actions.find(a=>a.kind==='move');assert(move);m.perform(1,move);
  assert.throws(()=>m.exportDomainCheckpoint(),/domain-boundary/);
  exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,cp,runtime),m);
});


test('seeded Carthaginian infantry static ability is verified without serializing a dynamic field',()=>{
  const seed=314,options={map_size:'tiny',factions:['aztecs','carthage'],city_based_supply:true,advanced_victory:true,fog_of_war:false},m=createMatch(seed,options,runtime);
  m.perform(0,{kind:'endTurn'});const record=m.exportDomainCheckpoint();
  const infantry=record.units.find(u=>u.unitId.startsWith('side1_')&&u.stats.testtest===true);assert(infantry);assert(!Object.hasOwn(infantry.data,'testtest'));
  exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,record,runtime),m);
  const corrupt=structuredClone(record),u=corrupt.units.find(u=>u.unitId===infantry.unitId);u.stats.testtest=false;
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,corrupt,runtime),/domain-static-ability/);
});

test('Small Black Forest bridges and supply-route fields preserve full state, private views and suffix',()=>{
  const seed=2026,options={map_size:'small',location:'black_forest',factions:['mongols','romans'],fog_of_war:true,city_based_supply:false,advanced_victory:false};
  const m=createMatch(seed,options,runtime);let previous=null,count=0;
  for(let i=0;i<6;i++){
    playTurn(m,m.snapshot().side,i%3===0);
    const record=JSON.parse(JSON.stringify(m.exportDomainCheckpoint()));
    assert(record.terrain.flat().some(t=>t.kind==='Bridge'&&t.data.is_supply_route===false),'fixture must contain a seeded bridge');
    assert(Buffer.byteLength(JSON.stringify(record))<786432);
    exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,record,runtime),m);
    if(previous)exactly(restoreDomainMatch(seed,options,m.log,m.completedTurns,previous,runtime),m);
    previous=record;count++;
  }
  assert(count===6&&m.log.length>=30);
  exactly(restoreCompactMatch(seed,options,m.log,m.completedTurns,runtime),m);
  const corrupt=structuredClone(previous);corrupt.terrain.flat().find(t=>t.kind==='Bridge').kind='Grass';
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,corrupt,runtime),/domain-entity-kind/);
  const corruptRoute=structuredClone(previous);corruptRoute.terrain.flat().find(t=>t.kind==='Bridge').data.is_supply_route=true;
  assert.throws(()=>restoreDomainMatch(seed,options,m.log,m.completedTurns,corruptRoute,runtime),/domain-supply-route/);
});
