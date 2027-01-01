  // Offline checkpoint experiment only. Never accept checkpoint input from clients.
  // Function fingerprints are a demonstrative reconstruction heuristic, not a
  // production-safe serialization contract. Distinct closures can share source.
  function checkpointRoots(){return {Game,Random,Victory,LineOfSight,LineOfSightBlocking,Units,Supply,Query,EnemyMoves,Entity,GUI,Action,Stats,Pathing,Battle,Dissent,DataTools,Factions,locations,noise,astar,entities:Crafty.debug(),handlers:Crafty.debug('handlers')};}
  const anchors=checkpointRoots();
  const prototypes={object:Object.prototype,array:Array.prototype,crafty:Crafty.fn,graph:Graph.prototype,node:Object.getPrototypeOf(new Graph([[1]]).grid[0][0]),score:Score.prototype,weather:Weather.prototype,map:MapCreator.prototype,retreat:RetreatConstraints.prototype,null:null};
  const functionCatalog=new Map(),sourceCatalog=new Map();
  function fkey(fn){let s=Function.prototype.toString.call(fn),v=2166136261;for(let i=0;i<s.length;i++)v=Math.imul(v^s.charCodeAt(i),16777619);return s.length+':'+(v>>>0).toString(16);}
  function register(root){let seen=new Set();function walk(v){if(v===null||!['object','function'].includes(typeof v)||seen.has(v))return;seen.add(v);if(typeof v==='function'){let key=fkey(v),source=Function.prototype.toString.call(v);if(sourceCatalog.has(key)&&sourceCatalog.get(key)!==source)throw Error('function fingerprint collision');sourceCatalog.set(key,source);if(!functionCatalog.has(key))functionCatalog.set(key,v);return;}for(let key of Object.keys(v)){let d=Object.getOwnPropertyDescriptor(v,key);if(d&&'value'in d)walk(d.value);}}
    walk(root);
  }
  for(let root of [...Object.values(anchors),Crafty.components(),...Object.values(prototypes)])register(root);
  function exportFullCheckpoint(){
    let nodes=[],seen=new Map(),roots=checkpointRoots(),anchorNames=new Map(Object.entries(roots).map(([k,v])=>[v,k]));
    function encode(v,path){
      if(v===undefined)return ['u']; if(v===null||typeof v==='string'||typeof v==='boolean')return v;
      if(typeof v==='number')return Number.isFinite(v)?v:['n',String(v)];
      if(typeof v==='function'){let key=fkey(v);if(!functionCatalog.has(key))throw Error('unknown function '+path+' '+String(v).slice(0,100));return ['f',key];}
      if(typeof v!=='object')throw Error('unsupported value '+path);
      if(seen.has(v))return ['r',seen.get(v)];
      let id=nodes.length;seen.set(v,id);let proto=Object.getPrototypeOf(v),name=Object.entries(prototypes).find(([,p])=>p===proto)?.[0];
      if(!name)throw Error('unknown prototype '+path+' '+proto?.constructor?.name);
      let row={p:name,a:anchorNames.get(v)||null,props:[]};nodes.push(row);
      if(Array.isArray(v))row.length=v.length;
      for(let k of Object.keys(v)){let d=Object.getOwnPropertyDescriptor(v,k);if(!d||!('value'in d))throw Error('accessor '+path+'.'+k);row.props.push([k,encode(d.value,path+'.'+k)]);}
      return ['r',id];
    }
    let root=encode(roots,'roots');return {version:1,rulesHash:RULES_HASH,seed,options:clone(overrides),seq:log.length,counter:Crafty.__pocGuid(),root,nodes,digest:checkpointDigest()};
  }
  function importFullCheckpoint(data,prefix){
    if(data.version!==1||data.rulesHash!==RULES_HASH||data.seed!==seed||JSON.stringify(data.options)!==JSON.stringify(overrides)||data.seq!==prefix.length)throw Error('bad checkpoint metadata');
    let objects=data.nodes.map(row=>{if(row.a){if(!Object.hasOwn(anchors,row.a))throw Error('unknown anchor');return anchors[row.a];}if(!Object.hasOwn(prototypes,row.p))throw Error('unknown prototype');return row.p==='array'?[]:Object.create(prototypes[row.p]);});
    function decode(x){if(!Array.isArray(x))return x;if(x[0]==='u')return undefined;if(x[0]==='n')return Number(x[1]);if(x[0]==='f'){if(!functionCatalog.has(x[1]))throw Error('unknown function token');return functionCatalog.get(x[1]);}if(x[0]==='r'){if(!objects[x[1]])throw Error('unknown ref');return objects[x[1]];}throw Error('bad token');}
    for(let i=0;i<data.nodes.length;i++){let row=data.nodes[i],o=objects[i];for(let k of Object.keys(o))delete o[k];if(Array.isArray(o))o.length=row.length;for(let [k,v]of row.props){if(k==='__proto__'||k==='constructor'||k==='prototype')throw Error('bad property');o[k]=decode(v);}}
    Crafty.__pocGuid(data.counter);invalidateActions();log.push(...clone(prefix));
    if(checkpointDigest()!==data.digest)throw Error('checkpoint digest mismatch');
  }
