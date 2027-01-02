import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreDomainMatch} from './generated.mjs';

// Test-only introspection of the actual domain entity (never part of a client
// projection). This compares the values the old info panel used to read.
const source=readFileSync(new URL('./generated.mjs',import.meta.url),'utf8');
const marker='return {exportDomainCheckpoint,importDomainCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn,';
assert(source.includes(marker));
const {createMatch:inspectableMatch}=await import('data:text/javascript;base64,'+Buffer.from(
  source.replace(marker,`return {inspectArmies:()=>JSON.parse(JSON.stringify(Crafty('Unit').get().map(u=>({
    id:u.id,side:u.side,attack:u.combat_ability,defense:u.defensive_ability,sightRadius:u.max_sight,
    pillagePerActive:u.pillage_ability*Game.supply_steal_factor,
    supplyPerTroop:u.supply_usage,supplyUsePerTurn:u.quantity*u.supply_usage,
    specialAbilities:u.special_abilities,mood:Game.dissent?{
      status:Dissent.getStatus(u.dissent),reasons:[...new Set(u.dissent_reasons||[])],improving:u.dissent>0&&!(u.dissent_reasons||[]).length}:null
  })))),exportDomainCheckpoint,importDomainCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn,`)
).toString('base64'));
const runtime={recordTrace:false,compactTurns:true};
function check(match){
  const domain=match.inspectArmies();let abilities=0,visibleEnemies=0;
  for(const side of [0,1]){
    const view=match.observe(side);
    for(const own of view.own){
      const {id,...expected}=domain.find(u=>u.id===own.id);
      delete expected.side;
      assert.deepEqual(own.armyStats,expected);
      abilities+=own.armyStats.specialAbilities.length;
    }
    for(const enemy of view.enemies){
      assert(!Object.hasOwn(enemy,'armyStats'));visibleEnemies++;
    }
  }
  return {abilities,visibleEnemies};
}

test('own army info matches live entity ratings, faction abilities and mood; visible enemies never get private fields',()=>{
  for(const factions of [['mongols','romans'],['aztecs','carthage']]){
    const m=inspectableMatch(42,{map_size:'tiny',factions,fog_of_war:false,dissent:true},runtime);
    const initial=check(m);assert(initial.abilities>0&&initial.visibleEnemies>0);
    const v=m.observe(0);const own=v.own[0];own.armyStats.specialAbilities.push('fake');
    assert(!m.observe(0).own.find(u=>u.id===own.id).armyStats.specialAbilities.includes('fake'));
    const pillage=v.actions.find(a=>a.kind==='unitAction'&&a.action==='pillage');
    assert(pillage);m.perform(0,pillage);check(m);
    m.perform(0,{kind:'endTurn'});check(m);
  }
  const m=inspectableMatch(42,{map_size:'tiny',dissent:false},runtime);
  check(m);assert(m.observe(0).own.every(u=>u.armyStats.mood===null));
});

test('domain checkpoint restores own army stats and mood exactly, including no-fog visible enemy exclusions',()=>{
  const seed=42,options={map_size:'tiny',factions:['mongols','romans'],fog_of_war:false,dissent:true},m=createMatch(seed,options,runtime);
  const pillage=m.observe(0).actions.find(a=>a.kind==='unitAction'&&a.action==='pillage');
  assert(pillage);m.perform(0,pillage);m.perform(0,{kind:'endTurn'});
  const cp=m.exportDomainCheckpoint();
  const r=restoreDomainMatch(seed,options,m.log,m.completedTurns,cp,runtime);
  for(const side of [0,1]){
    assert.deepEqual(r.observe(side,true),m.observe(side,true));
    assert(r.observe(side).enemies.every(u=>!Object.hasOwn(u,'armyStats')));
  }
});
