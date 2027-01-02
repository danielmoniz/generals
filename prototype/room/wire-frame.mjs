// Versioned terrain-only transport representation. Encode only the already
// authorized per-role observation, never canonical game state or hidden fields.
// The normal JSON protocol (no wire marker) remains unchanged for smaller maps.
export function packWireFrame(frame){
  const grid=frame.view.terrain, shapes=[], ids=new Map();
  const tiles=grid.map(column=>column.map(tile=>{
    const keys=Object.keys(tile),key=JSON.stringify(keys);
    if(!ids.has(key)){ids.set(key,shapes.length);shapes.push(keys)}
    return [ids.get(key),...keys.map(k=>tile[k])];
  }));
  const packed={...frame,wire:1,view:{...frame.view,terrain:{shapes,tiles}}};
  // Reject non-decodable observations before persistence, rather than sending
  // a frame the client cannot render. The source projection is already JSON.
  decodeWireFrame(packed);
  return packed;
}
// Self-contained so the same decoder is embedded in both browser clients.
export function decodeWireFrame(frame){
  if(!Object.hasOwn(frame,'wire'))return frame;
  function fail(){throw Error('invalid-wire-frame')}
  const forbidden=new Set(['__proto__','constructor','prototype']);
  const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.getPrototypeOf(o)===Object.prototype;
  const validKey=k=>typeof k==='string'&&k.length<=64&&!forbidden.has(k);
  function value(v,depth=0){
    if(v===null||typeof v==='boolean'||Number.isFinite(v)||typeof v==='string'&&v.length<=512)return v;
    if(depth>0||!plain(v)||Object.keys(v).length>32||!Object.keys(v).every(validKey))fail();
    const result={};for(const k of Object.keys(v))result[k]=value(v[k],depth+1);
    return result;
  }
  if(frame.wire!==1||frame.type!=='state'||!Number.isSafeInteger(frame.seq)||!plain(frame.view)||!plain(frame.view.size)||!plain(frame.view.terrain))fail();
  const {width,height}=frame.view.size,{shapes,tiles}=frame.view.terrain;
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width*height>920||
      !Array.isArray(shapes)||shapes.length<1||shapes.length>64||
      !shapes.every(s=>Array.isArray(s)&&s.length>=1&&s.length<=32&&s.every(validKey)&&new Set(s).size===s.length)||
      new Set(shapes.map(s=>JSON.stringify(s))).size!==shapes.length||
      !Array.isArray(tiles)||tiles.length!==width||!tiles.every(c=>Array.isArray(c)&&c.length===height))fail();
  const terrain=tiles.map(column=>column.map(tile=>{
    if(!Array.isArray(tile)||!Number.isSafeInteger(tile[0])||tile[0]<0||tile[0]>=shapes.length||tile.length!==shapes[tile[0]].length+1)fail();
    const result={};for(let i=0;i<shapes[tile[0]].length;i++)result[shapes[tile[0]][i]]=value(tile[i+1]);
    return result;
  }));
  const {wire,...rest}=frame;
  return {...rest,view:{...frame.view,terrain}};
}
