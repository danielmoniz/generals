// Lossless deterministic storage-only representation of canonical domain state.
// The engine's raw v1 checkpoint and its own state/action digests are unchanged.
// Arrays use -1, objects use an ordered property-shape index. No values omitted,
// no seeded-field inference, no native compression/async inside transactions.
export const STORAGE_VERSION=2;
const maxDepth=64,maxShapes=1024,maxKeys=128,maxExpansion=4*1024*1024;
const reserved=new Set(['__proto__','prototype','constructor']);
function validKeys(keys){
  return Array.isArray(keys)&&keys.length<=maxKeys&&new Set(keys).size===keys.length&&keys.every(k=>typeof k==='string'&&k.length<=256&&!reserved.has(k));
}
export function encodeDomainRecord(checkpoint){
  const shapes=[],ids=new Map();
  function encode(value,depth=0){
    if(depth>maxDepth)throw Error('domain-storage-depth');
    if(value===null||typeof value!=='object'){
      if(value===null||typeof value==='string'||typeof value==='boolean'||Number.isFinite(value))return value;
      throw Error('domain-storage-value');
    }
    if(Array.isArray(value)){
      const keys=Object.keys(value);if(keys.length!==value.length||keys.some((k,i)=>k!==String(i)))throw Error('domain-storage-array');
      return [-1,...value.map(v=>encode(v,depth+1))];
    }
    if(Object.getPrototypeOf(value)!==Object.prototype)throw Error('domain-storage-object');
    const keys=Object.keys(value);if(!validKeys(keys))throw Error('domain-storage-keys');
    const key=JSON.stringify(keys);
    if(!ids.has(key)){if(shapes.length>=maxShapes)throw Error('domain-storage-shapes');ids.set(key,shapes.length);shapes.push(keys);}
    return [ids.get(key),...keys.map(k=>encode(value[k],depth+1))];
  }
  const data=encode(checkpoint);
  return JSON.stringify({codec:STORAGE_VERSION,shapes,data});
}
export function decodeDomainRecord(text,version){
  const value=JSON.parse(text);
  // Existing raw v1 rows are still valid, subject to the exact same envelope
  // and engine verification. A rollback ignoring v2 simply replays chronology.
  if(version===1)return value;
  if(version!==STORAGE_VERSION||!value||Object.keys(value).sort().join(',')!=='codec,data,shapes'||value.codec!==STORAGE_VERSION||!Array.isArray(value.shapes)||value.shapes.length>maxShapes||!value.shapes.every(validKeys))throw Error('domain-storage-version');
  if(new Set(value.shapes.map(s=>JSON.stringify(s))).size!==value.shapes.length)throw Error('domain-storage-duplicate-shape');
  // Bound reconstructed canonical JSON in character units as we walk; raw
  // encoded bytes are bounded independently by the existing storage envelope.
  // This also prevents a malformed shape table from amplifying tiny input
  // into a massive allocation. No unchecked dynamic object keys.
  let budget=maxExpansion;
  function spend(n){budget-=n;if(budget<0)throw Error('domain-storage-expansion')}
  function decode(v,depth=0){
    if(depth>maxDepth)throw Error('domain-storage-depth');
    if(v===null||typeof v!=='object'){
      if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isFinite(v)){spend(JSON.stringify(v).length);return v}
      throw Error('domain-storage-value');
    }
    if(!Array.isArray(v)||v.length<1||!Number.isSafeInteger(v[0]))throw Error('domain-storage-node');
    spend(v.length+1);
    if(v[0]===-1)return v.slice(1).map(x=>decode(x,depth+1));
    const keys=value.shapes[v[0]];
    if(!keys||keys.length!==v.length-1)throw Error('domain-storage-shape');
    const o={};
    for(let i=0;i<keys.length;i++){const k=keys[i];spend(JSON.stringify(k).length+1);o[k]=decode(v[i+1],depth+1);}
    return o;
  }
  return decode(value.data);
}
