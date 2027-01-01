import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch,restoreDomainMatch} from '../headless/generated.mjs';
import {encodeDomainRecord,decodeDomainRecord,STORAGE_VERSION} from './domain-storage-codec.mjs';
const rt={recordTrace:false,compactTurns:true};
test('storage v2 encodes losslessly without losing ordered keys, arrays, packed value tags or v1 compatibility',()=>{
  const sample={z:[{z:1,a:2},{z:3,a:4},[],null],a:[{a:1,z:2}],tags:[{$u:1},{$n:'NaN'},{$a:3,e:[['1','value']]}],empty:{}};
  const raw=JSON.stringify(sample),encoded=encodeDomainRecord(sample);
  assert.equal(JSON.stringify(decodeDomainRecord(encoded,STORAGE_VERSION)),raw);
  assert.deepEqual(decodeDomainRecord(raw,1),sample);
  assert.equal(encodeDomainRecord(sample),encoded);
  // Canonical engine data expresses sparse/undefined values with tags.
  assert.throws(()=>encodeDomainRecord({a:new Array(2)}),/domain-storage-array/);
  assert.throws(()=>encodeDomainRecord({a:undefined}),/domain-storage-value/);
});
test('storage decoder rejects malformed shape, dynamic key, duplicate shape, depth and expansion',()=>{
  const encoded=(shapes,data)=>JSON.stringify({codec:2,shapes,data});
  for(const x of [
    encoded([['__proto__']],[0,1]),encoded([['a','a']],[0,1,2]),encoded([['a'],['a']],[0,1]),
    encoded([['a']],[0]),encoded([['a']],[0,{$u:1}]),encoded([['a']],[9,1]),encoded([],[-2]),
    encoded([],Array.from({length:1},()=>0)),encoded([],[-1,...[]]).replace('"codec":2','"codec":3')
  ])assert.throws(()=>decodeDomainRecord(x,2),/domain-storage/);
  let nested=null;for(let i=0;i<66;i++)nested=[-1,nested];assert.throws(()=>decodeDomainRecord(encoded([],nested),2),/depth/);
  const keys=Array.from({length:64},(_,i)=>'k'+i+'x'.repeat(240)),node=[0,...keys.map(()=>0)];
  const bomb=encoded([keys],[-1,...Array.from({length:300},()=>node)]);
  assert(Buffer.byteLength(bomb)<786432);assert.throws(()=>decodeDomainRecord(bomb,2),/expansion/);
});
test('Large Black Forest and Small bridge canonical snapshots and private projections exactly round-trip',()=>{
  for(const [size,seed] of [['large',42],['small',2026]]){
    const options={map_size:size,location:'black_forest',factions:['mongols','romans'],city_based_supply:true,fog_of_war:true,fire:true},m=createMatch(seed,options,rt);
    for(let i=0;i<2;i++){const side=m.snapshot().side,v=m.observe(side);const move=v.actions.find(a=>a.kind==='move');if(move)m.perform(side,move);m.perform(side,{kind:'endTurn'})}
    const checkpoint=m.exportDomainCheckpoint(),raw=JSON.stringify(checkpoint),packed=encodeDomainRecord(checkpoint),decoded=decodeDomainRecord(packed,2);
    assert.equal(JSON.stringify(decoded),raw);
    assert(Buffer.byteLength(packed)<786432);
    assert(Buffer.byteLength(packed)<Buffer.byteLength(raw)*.6);
    if(size==='large')assert(Buffer.byteLength(raw)>786432);
    if(size==='small')assert(decoded.terrain.flat().some(t=>t.kind==='Bridge'&&t.data.is_supply_route===false));
    const restored=restoreDomainMatch(seed,options,m.log,m.completedTurns,decoded,rt);
    assert.equal(JSON.stringify(restored.snapshot()),JSON.stringify(m.snapshot()));
    for(const side of [0,1])assert.equal(JSON.stringify(restored.observe(side,true)),JSON.stringify(m.observe(side,true)));
  }
});
