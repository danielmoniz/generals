// Durable storage adapter. The chronological, validated event log is always
// authoritative. Compact records are a bounded derived replay index.
import {createMatch,restoreMatch,restoreCompactMatch,restoreDomainMatch,RULES_HASH} from '../headless/generated.mjs';
import {hostedDomainCanary} from './security-policy.mjs';
import {STORAGE_VERSION,encodeDomainRecord,decodeDomainRecord} from './domain-storage-codec.mjs';
const MAX_CHECKPOINT_BYTES=262144,MAX_CHECKPOINT_TOTAL=2097152;
const MAX_DOMAIN_BYTES=786432,DOMAIN_EVENT_CADENCE=10;
// Local benchmark override only, to measure the every-turn trade-off.
const domainCadence=env=>env.GENERALS_DOMAIN_CADENCE==='1'?1:DOMAIN_EVENT_CADENCE;
// Hosted opt-in must be independently authorized for this fresh room.
const domainEnabled=(env,freshHostedRoom=false)=>env.GENERALS_DOMAIN_CHECKPOINTS==='1'&&
  (env.GENERALS_HOSTED!=='1'||(freshHostedRoom&&hostedDomainCanary(env)))&&env.GENERALS_COMPACT_TURNS!=='0';
// Accidental-corruption detection for internal derived data, not an auth boundary.
function digest(text){let a=2166136261,b=0x9e3779b9;for(let i=0;i<text.length;i++){const n=text.charCodeAt(i);a=Math.imul(a^n,16777619);b=Math.imul(b^n,2246822519);}return text.length+':'+(a>>>0).toString(16)+':'+(b>>>0).toString(16);}
const bytes=text=>new TextEncoder().encode(text).byteLength;
export function ensureReplaySchema(sql,env,freshHostedRoom=false) {
  sql.exec('CREATE TABLE IF NOT EXISTS turn_checkpoints (through_seq INTEGER PRIMARY KEY, record TEXT NOT NULL)');
  if(env&&domainEnabled(env,freshHostedRoom))sql.exec('CREATE TABLE IF NOT EXISTS state_checkpoints (through_seq INTEGER PRIMARY KEY, version INTEGER NOT NULL, rules_hash TEXT NOT NULL, record TEXT NOT NULL, record_digest TEXT NOT NULL, prefix_digest TEXT NOT NULL, compact_digest TEXT NOT NULL)');
}
export function replayOptions(env) {
  return {recordTrace:false,compactTurns:env.GENERALS_COMPACT_TURNS!=='0'};
}
function boundedRecords(runtime){
  const rows=[];let total=0,previous=0;
  for(const record of runtime.completedTurns||[]){
    const text=JSON.stringify(record),size=bytes(text);
    if(!Number.isSafeInteger(record.throughSeq)||record.throughSeq<=previous||size>MAX_CHECKPOINT_BYTES||total+size>MAX_CHECKPOINT_TOTAL)break;
    rows.push({through_seq:record.throughSeq,record:text});total+=size;previous=record.throughSeq;
  }
  return rows;
}
export function loadPersistedRuntime(ctx,sql,env,seed,options,freshHostedRoom=false){
  const events=sql.exec('SELECT seq,side,command FROM events ORDER BY seq').toArray();
  const log=events.map((event,index)=>{
    if(event.seq!==index+1||(event.side!==0&&event.side!==1))throw Error('event-log-corrupt');
    const command=JSON.parse(event.command);
    if(!command||typeof command!=='object'||Array.isArray(command))throw Error('event-log-corrupt');
    return {side:event.side,command};
  });
  const optionsForRuntime=replayOptions(env);
  const rows=sql.exec('SELECT through_seq,record FROM turn_checkpoints ORDER BY through_seq').toArray();
  let runtime;
  if(optionsForRuntime.compactTurns&&rows.length){
    try{
      const records=rows.map(row=>{
        const record=JSON.parse(row.record);
        if(record.throughSeq!==row.through_seq)throw Error('invalid-compact-turn');
        return record;
      });
      if(domainEnabled(env,freshHostedRoom)){
        const cp=sql.exec('SELECT * FROM state_checkpoints ORDER BY through_seq DESC LIMIT 1').toArray()[0];
        if(cp){
          try{
            if(![1,STORAGE_VERSION].includes(cp.version)||cp.rules_hash!==RULES_HASH||!Number.isSafeInteger(cp.through_seq)||cp.through_seq<1||cp.through_seq>log.length||bytes(cp.record)>MAX_DOMAIN_BYTES||digest(cp.record)!==cp.record_digest||digest(JSON.stringify(log.slice(0,cp.through_seq)))!==cp.prefix_digest||digest(JSON.stringify(records.filter(r=>r.throughSeq<=cp.through_seq)))!==cp.compact_digest)throw Error('invalid-domain-envelope');
            const checkpoint=decodeDomainRecord(cp.record,cp.version);if(checkpoint.throughSeq!==cp.through_seq)throw Error('invalid-domain-sequence');
            runtime=restoreDomainMatch(seed,options,log,records,checkpoint,optionsForRuntime);
          }catch{
            // Reject only this optional state checkpoint; compact chronology is
            // still validated by the established replay implementation below.
            console.warn('generals-domain-checkpoint-fallback');
            sql.exec('DELETE FROM state_checkpoints');
          }
        }
      }
      if(!runtime)runtime=restoreCompactMatch(seed,options,log,records,optionsForRuntime);
    }catch{
      // The derived index may be bad; replay the complete authoritative log
      // under the exact pinned rules build, never use the partial runtime.
      console.warn('generals-compact-replay-fallback');
      if(domainEnabled(env,freshHostedRoom))sql.exec('DELETE FROM state_checkpoints');
      runtime=restoreMatch(seed,options,log,optionsForRuntime);
    }
  }else runtime=log.length?restoreMatch(seed,options,log,optionsForRuntime):createMatch(seed,options,optionsForRuntime);
  // Migrate a same-rules legacy room with a missing/invalid derived index by
  // rebuilding it from validated chronology. Never rewrite accepted events.
  if(optionsForRuntime.compactTurns){
    const derived=boundedRecords(runtime);
    if(JSON.stringify(rows)!==JSON.stringify(derived)){
      ctx.storage.transactionSync(()=>{
        sql.exec('DELETE FROM turn_checkpoints');
        for(const row of derived)sql.exec('INSERT INTO turn_checkpoints VALUES (?,?)',row.through_seq,row.record);
      });
    }
  }
  return {runtime,seq:events.length,views:new Map()};
}
export function persistAccepted(ctx,sql,env,match,side,command,freshHostedRoom=false){
  const seq=match.seq;
  ctx.storage.transactionSync(()=>{
    sql.exec('INSERT INTO events VALUES (?, ?, ?)',seq,side,JSON.stringify(command));
    if(!replayOptions(env).compactTurns||command.kind!=='endTurn')return;
    const checkpoints=match.runtime.completedTurns||[],last=checkpoints.at(-1);
    if(!last||last.throughSeq!==seq)return; // Optional index may fail; full event still persists.
    const text=JSON.stringify(last),size=bytes(text);
    const existing=sql.exec('SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(record AS BLOB))),0) AS bytes FROM turn_checkpoints').one();
    // Only a contiguous bounded prefix is stored. A later oversized record
    // cannot create a gap that would be interpreted as an accepted turn.
    if(existing.count!==checkpoints.length-1||size>MAX_CHECKPOINT_BYTES||existing.bytes+size>MAX_CHECKPOINT_TOTAL)return;
    sql.exec('INSERT INTO turn_checkpoints VALUES (?,?)',seq,text);
    if(domainEnabled(env,freshHostedRoom)){
      const previous=sql.exec('SELECT MAX(through_seq) AS seq FROM state_checkpoints').one().seq??0;
      // Bound write work by accepted sequence and completed-turn boundaries.
      // Keep at most one row; the original event and compact index remain.
      if(seq-previous>=domainCadence(env)){
        let checkpoint,record;
        try{checkpoint=match.runtime.exportDomainCheckpoint();record=encodeDomainRecord(checkpoint);if(bytes(record)>MAX_DOMAIN_BYTES)throw Error('domain-size');}
        catch{console.warn('generals-domain-checkpoint-skip');return;}
        try{
          sql.exec('DELETE FROM state_checkpoints');
          sql.exec('INSERT INTO state_checkpoints VALUES (?,?,?,?,?,?,?)',seq,STORAGE_VERSION,RULES_HASH,record,digest(record),digest(JSON.stringify(match.runtime.log)),digest(JSON.stringify(checkpoints)));
        }catch{console.warn('generals-domain-checkpoint-write-skip');}
      }
    }
  });
}
