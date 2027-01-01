import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const digest=x=>createHash('sha256').update(x).digest('hex');
const prefixDigest=log=>digest(JSON.stringify(log));
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
// Run against the generated module built at exact commit 35218a8.
const {createMatch,restoreCompactMatch,restoreMatch,RULES_HASH}=await import(pathToFileURL(resolve(process.argv[2]||'prototype/headless/generated.mjs')).href);
const q=(a,p)=>a.length?Math.round([...a].sort((x,y)=>x-y)[Math.ceil(a.length*p)-1]*10)/10:null;
const runtime={recordTrace:false,compactTurns:false};
const sizes=process.argv.slice(3).length?process.argv.slice(3):['tiny','small'];
for(const size of sizes)for (const seed of [7,314]){
  const options={map_size:size,fire:true,city_based_supply:seed!==42,advanced_victory:seed===314,fog_of_war:seed!==314,
    location:seed===7?'test':'black_forest',factions:seed===314?['aztecs','carthage']:['mongols','romans']};
  if(process.env.SKIP_CASE===size+':'+seed)continue;
  const start=performance.now(),m=createMatch(seed,options,runtime),init=performance.now()-start;
  let frameMax=0,accepted=0,turns=0,unavailable=0,projectionChecks=0;
  const times={},cold=[],frames=()=>[m.observe(0),m.observe(1)];
  const scratch=fs.mkdtempSync(join(tmpdir(),'generals-checkpoint-'));const dbPath=join(scratch,'match.sqlite');
  let db=new DatabaseSync(dbPath);
  db.exec('CREATE TABLE event(seq INTEGER PRIMARY KEY, side INTEGER NOT NULL, command TEXT NOT NULL); CREATE TABLE checkpoint(slot INTEGER PRIMARY KEY CHECK(slot=1), seq INTEGER, rules_hash TEXT, version INTEGER, prefix_sha TEXT, blob_sha TEXT, blob BLOB)');
  let stored=0;
  function writeEvents(checkpoint){
    db.exec('BEGIN IMMEDIATE');
    try{const insert=db.prepare('INSERT INTO event VALUES (?,?,?)'); for(let i=stored;i<m.log.length;i++)insert.run(i+1,m.log[i].side,JSON.stringify(m.log[i].command));
      if(checkpoint)db.prepare('INSERT OR REPLACE INTO checkpoint VALUES (1,?,?,?,?,?,?)').run(m.log.length,RULES_HASH,1,prefixDigest(m.log),digest(checkpoint),checkpoint);
      db.exec('COMMIT');stored=m.log.length;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function coldRestore(){
    db.close();db=new DatabaseSync(dbPath);const rows=db.prepare('SELECT * FROM event ORDER BY seq').all();
    const log=rows.map(({seq,side,command},idx)=>{assert.equal(seq,idx+1);return {side,command:JSON.parse(command)};});
    const cp=db.prepare('SELECT * FROM checkpoint WHERE slot=1').get();
    try{if(!cp||cp.rules_hash!==RULES_HASH||cp.version!==1||cp.seq>log.length||cp.seq<0||cp.prefix_sha!==prefixDigest(log.slice(0,cp.seq))||cp.blob_sha!==digest(cp.blob))throw Error('checkpoint envelope mismatch');
      const copy=createMatch(seed,options,runtime);copy.importFullCheckpoint(JSON.parse(gunzipSync(cp.blob)),log.slice(0,cp.seq));for(const e of log.slice(cp.seq))copy.perform(e.side,e.command);return {copy,source:'checkpoint'};
    }catch(e){return {copy:restoreMatch(seed,options,log,runtime),source:'chronological-fallback',reason:String(e)};}
  }
  let views=frames();
  function checkFrame(){
    for(let side=0;side<2;side++){
      const v=views[side];
      frameMax=Math.max(frameMax,Buffer.byteLength(JSON.stringify({type:'state',seq:accepted,view:v})));
      assert(v.enemies.every(u=>!('plannedTurns' in u)&&!('plannedPath' in u)&&!('supply' in u)&&u.side!==side&&v.terrain[u.at.x][u.at.y].visible));
      assert(v.actions.every(a=>a.unitId===undefined||v.own.some(u=>u.id===a.unitId)));
    }
  }
  checkFrame();
  let prior=null;
  function exact(copy){assert.deepEqual(copy.snapshot(),m.snapshot());assert.deepEqual([copy.observe(0,true),copy.observe(1,true)],views);assert.deepEqual(copy.log,m.log);}
  function compare(verifyFull=false){
    // Append accepted events atomically without overwriting the checkpoint.
    // Close/re-open storage to simulate a cold runtime, then apply only suffix.
    if(prior!==null){writeEvents(null);const q=performance.now(),r=coldRestore();assert.equal(r.source,'checkpoint');exact(r.copy);var suffixMs=Math.round(performance.now()-q);}
    const startWrite=performance.now(), data=m.exportFullCheckpoint(),text=JSON.stringify(data),gzip=gzipSync(text);writeEvents(gzip);const writeMs=performance.now()-startWrite;
    const s=performance.now(), r=coldRestore(), t=performance.now();assert.equal(r.source,'checkpoint');exact(r.copy);
    const report={seq:accepted,rawBytes:Buffer.byteLength(text),gzipBytes:gzip.length,writeMs:Math.round(writeMs),restoreMs:Math.round(t-s),projectionMs:Math.round(performance.now()-t)};
    if(prior!==null){report.suffix=accepted-prior;report.suffixMs=suffixMs;}
    prior=accepted;
    const f=performance.now(),full=restoreMatch(seed,options,m.log,runtime);report.fullMs=Math.round(performance.now()-f);exact(full);
    if(verifyFull){
      // Corrupt the stored blob, ensure complete original replay succeeds.
      db.prepare('UPDATE checkpoint SET blob=? WHERE slot=1').run(Buffer.from('corrupt'));
      let fallback=coldRestore();assert.equal(fallback.source,'chronological-fallback');exact(fallback.copy);report.corruptFallback=true;
      // Reinstall verified checkpoint, then simulate a mismatched rules version.
      writeEvents(gzip);db.prepare('UPDATE checkpoint SET rules_hash=? WHERE slot=1').run('wrong-rules');
      fallback=coldRestore();assert.equal(fallback.source,'chronological-fallback');exact(fallback.copy);report.versionFallback=true;writeEvents(gzip);
    }
    cold.push(report);console.log('checkpoint',JSON.stringify({size,seed,...report}));
  }
  function act(side,command){
    if(accepted>=180||views[side].winner!==null)return false;
    const t=performance.now();
    try{m.perform(side,command)}catch(e){if(!String(e).includes('invalid-action')){throw e;}unavailable++;return false;}
    views=frames();const k=performance.now();accepted++;
    checkFrame();const total=performance.now()-t;
    (times[command.kind]??=[]).push(total);
    if((size==='tiny'&&seed===7?[30,90,150,180]:[60,120,180]).includes(accepted))compare();
    if(accepted%19===0){for(let i=0;i<2;i++)assert.deepEqual(m.observe(i,true),views[i]);projectionChecks+=2;}
    return true;
  }
  try{
  while(accepted<180&&turns<55&&views[0].winner===null){
    const side=views[0].turn;
    let units=views[side].own.map(u=>u.id);
    for(const id of units){
      const v=views[side],u=v.own.find(a=>a.id===id);if(!u||accepted>=180||v.winner!==null)break;
      // A real mix: capture, sack, pillage or fire when available. Avoid only
      // constantly moving at battle speed; some turns edit a route first.
      if((turns+seed)%3===0){
        const action=v.actions.find(a=>a.kind==='unitAction'&&a.unitId===id&&['start_fire','capture','sack','pillage'].includes(a.action));
        if(action)act(side,action);
      }
      const own=views[side].own.find(a=>a.id===id);if(!own)continue;
      const v2=views[side], goals=v2.enemies.filter(e=>e.id).map(e=>e.at);
      const goal=goals.length&&seed!==7?goals[0]:{x:Math.floor(v2.size.width/2)+(side===0?2:-2),y:Math.floor(v2.size.height/2)};
      const dist=p=>Math.abs(p.x-goal.x)+Math.abs(p.y-goal.y);
      const moves=v2.actions.filter(a=>a.kind==='move'&&a.unitId===id).sort((a,b)=>dist(a.target)-dist(b.target)||a.target.x-b.target.x||a.target.y-b.target.y);
      if(moves.length&&own.canPlan&&(turns+seed)%4===0){
        // pick legal target as a confirmed path edit; then append another legal
        // destination from the current private observation when available.
        if(act(side,{kind:'planMove',unitId:id,target:moves[0].target})){
          const now=views[side].own.find(a=>a.id===id);
          if(now?.canQueue&&moves.length>1)act(side,{kind:'queueMove',unitId:id,target:moves[1].target});
        }
      }
      else if(moves.length)act(side,moves[0]);
      if(accepted>=180)break;
    }
    if(accepted<180&&views[side].winner===null){act(side,{kind:'endTurn'});turns++;}
  }
  compare(true);compare(false);
  const all=Object.values(times).flat();
  console.log(JSON.stringify({RULES_HASH,size,seed,options,tiles:views[0].size.width*views[0].size.height,initMs:Math.round(init),accepted,turns,winner:views[0].winner,unavailable,maxFrameBytes:frameMax,limitExceeded:frameMax>262144,actionP95:q(all,.95),worstAction:q(all,1),kind:Object.fromEntries(Object.entries(times).map(([k,v])=>[k,{n:v.length,p95:q(v,.95),max:q(v,1)}])),cold,projectionChecks,wallMs:Math.round(performance.now()-start)}));
  }catch(error){console.log(JSON.stringify({size,seed,error:String(error),accepted,turns,maxFrameBytes:frameMax,cold,kind:Object.fromEntries(Object.entries(times).map(([k,v])=>[k,{n:v.length,p95:q(v,.95),max:q(v,1)}]))}));process.exitCode=1;} finally {db.close();fs.rmSync(scratch,{recursive:true,force:true});}
}
