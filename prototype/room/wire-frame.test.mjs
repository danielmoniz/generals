import test from 'node:test';
import assert from 'node:assert/strict';
import {createMatch} from '../headless/generated.mjs';
import {packWireFrame,decodeWireFrame} from './wire-frame.mjs';
test('complete private terrain, remembered fields and omission survive wire packing',()=>{
  const m=createMatch(42,{map_size:'large',location:'black_forest',factions:['mongols','romans'],city_based_supply:true,advanced_victory:true,fire:true,fog_of_war:true});
  for(let turn=0;turn<3;turn++){
    for(const side of [0,1]){
      const frame={type:'state',seq:m.log.length,view:m.observe(side,true),requestId:String(turn+1)};
      const packed=packWireFrame(frame),wire=JSON.stringify(packed);
      assert.deepEqual(decodeWireFrame(JSON.parse(wire)),frame);
      assert(Buffer.byteLength(wire)<Buffer.byteLength(JSON.stringify(frame))*.7);
      for(const tile of decodeWireFrame(JSON.parse(wire)).view.terrain.flat())if(!tile.visible)assert(!Object.hasOwn(tile,'owner'));
    }
    m.perform(m.observe(0).turn,{kind:'endTurn'});
  }
});
test('decoder rejects version, bounds, malformed shape and prototype pollution',()=>{
  const f={type:'state',seq:0,view:{size:{width:1,height:1},terrain:[[{type:'Grass',visible:false,lastKnown:{fire:true}}]]}};
  assert.strictEqual(decodeWireFrame(f),f);
  const good=packWireFrame(f);assert.deepEqual(decodeWireFrame(JSON.parse(JSON.stringify(good))),f);
  for(const mutate of [
    x=>x.wire=2, x=>x.view.size.width=921, x=>x.view.terrain.shapes[0].push('visible'),
    x=>x.view.terrain.shapes[0][0]='__proto__', x=>x.view.terrain.tiles[0][0][0]=999,
    x=>x.view.terrain.tiles[0][0].pop(), x=>x.view.terrain.tiles[0][0][3]={constructor:1},
    x=>x.view.terrain.tiles[0][0][3]={nested:{nested:1}},x=>x.view.terrain.tiles[0][0][1]='x'.repeat(513)
  ]){const bad=structuredClone(good);mutate(bad);assert.throws(()=>decodeWireFrame(bad),/invalid-wire-frame/)}
});
