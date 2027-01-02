import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMatch,restoreMatch,restoreDomainMatch,restoreCompactMatch} from './generated.mjs';
import {playTurn} from './selfplay.mjs';
const options={map_size:'tiny',fire:false,city_based_supply:false,fog_of_war:true,location:'black_forest',factions:['romans','carthage']};
const runtime={recordTrace:false,compactTurns:true};
function playFour(make=createMatch){const m=make(7,options,runtime);for(let i=0;i<4;i++)playTurn(m,m.observe(0).turn);return m}

test('actual ongoing battle reports original totals, combat role, ranks, casualties and retained own updates after render',()=>{
 const m=playFour(),a=m.observe(0),b=m.observe(1);
 assert.equal(a.turn,0);assert.equal(a.activeBattles.length,1);assert.equal(b.activeBattles.length,1);
 const active=a.activeBattles[0],inactive=b.activeBattles[0];
 assert.deepEqual(active.at,inactive.at);assert(active.opponent);assert.equal(inactive.opponent,null);
 assert.equal(active.rounds,1);assert.equal(active.own.role,'defender');assert.equal(inactive.own.role,'attacker');
 for(const [v,report] of [[a,active],[b,inactive]]){
  const group=report.own,units=group.units;
  assert(units.length>0);assert(units.every(u=>v.own.some(x=>x.id===u.id&&x.battle&&x.active===u.active&&x.quantity===u.quantity)));
  assert.equal(group.active,units.reduce((n,u)=>n+u.active,0));assert.equal(group.injured,units.reduce((n,u)=>n+u.injured,0));
  assert.equal(group.quantity,group.active+group.injured);assert(Number.isFinite(group.casualties));assert(units.every(u=>Number.isFinite(u.rank)));
 }
 assert.deepEqual(active.opponent.units,inactive.own.units);
 assert(inactive.own.updates.some(u=>u.event==='killed'&&u.name==='Himilco'));
 // The legacy renderer consumed updates when printing; preserve exactly the
 // new display state across full, compact, and domain checkpoint restores.
 const cp=m.exportDomainCheckpoint();
 for(const restored of [restoreMatch(7,options,m.log,runtime),restoreCompactMatch(7,options,m.log,m.completedTurns,runtime),restoreDomainMatch(7,options,m.log,m.completedTurns,cp,runtime)]){
   assert.deepEqual(restored.snapshot(),m.snapshot());for(const side of [0,1])assert.deepEqual(restored.observe(side,true),m.observe(side,true));
 }
});
test('hidden adversary changes, casualty count, rank and unit events cannot change inactive participating view',async()=>{
 const source=readFileSync(new URL('./generated.mjs',import.meta.url),'utf8'),marker='return {exportDomainCheckpoint,importDomainCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn,';
 const {createMatch:inspectable}=await import('data:text/javascript;base64,'+Buffer.from(source.replace(marker,`return {alterHidden(){
    const battle=Crafty('Battle').get()[0],unit=battle.defenders[0];unit.quantity+=100;unit.rank=999;
    battle.casualties[Battle.DEFENDER]+=100;
    battle.report_updates.push({side:0,name:'HIDDEN_CHANGED',event:'retreated',alive:true,quantity:1234,active:1234,injured:0});
 },exportDomainCheckpoint,importDomainCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn,`)).toString('base64'));
 const m=playFour(inspectable),before=m.observe(1,true),activeBefore=m.observe(0,true),snap=m.snapshot();
 assert.equal(before.activeBattles[0].opponent,null);assert.deepEqual(before.enemies,[]);
 m.alterHidden();assert.notDeepEqual(m.snapshot(),snap);
 assert.deepEqual(m.observe(1,true),before);assert.notDeepEqual(m.observe(0,true).activeBattles,activeBefore.activeBattles);
});
