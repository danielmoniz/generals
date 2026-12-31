// Durable storage adapter. The chronological, validated event log is always
// authoritative. Compact records are a bounded derived replay index.
import {createMatch,restoreMatch,restoreCompactMatch} from '../headless/generated.mjs';
const MAX_CHECKPOINT_BYTES=262144,MAX_CHECKPOINT_TOTAL=2097152;
const bytes=text=>new TextEncoder().encode(text).byteLength;
export function ensureReplaySchema(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS turn_checkpoints (through_seq INTEGER PRIMARY KEY, record TEXT NOT NULL)');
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
export function loadPersistedRuntime(ctx,sql,env,seed,options){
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
      runtime=restoreCompactMatch(seed,options,log,records,optionsForRuntime);
    }catch{
      // The derived index may be bad; replay the complete authoritative log
      // under the exact pinned rules build, never use the partial runtime.
      console.warn('generals-compact-replay-fallback');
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
export function persistAccepted(ctx,sql,env,match,side,command){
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
  });
}
