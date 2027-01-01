// Offline Node-only instrumentation of the immutable generated rule module.
// Do not import the resulting module in Workers or expose its checkpoint hooks.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const output=process.argv[2];if(!output)throw Error('Usage: node tools/checkpoint-poc/build.cjs /tmp/experimental.mjs');
const root=path.resolve(__dirname,'../..'), baseline=path.join(root,'prototype/headless/generated.mjs');
execFileSync(process.execPath,[path.join(root,'prototype/headless/build.cjs')]);
let source=fs.readFileSync(baseline,'utf8');
const core='module.exports = Crafty;',entry='  return {observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn';
if(source.split(core).length!==2||source.split(entry).length!==2)throw Error('upstream source changed: review checkpoint instrumentation');
source=source.replace(core,'Crafty.__pocGuid = function(v){if(v!==undefined)GUID=v;return GUID;};\n'+core);
source=source.replace(entry,fs.readFileSync(path.join(__dirname,'codec.inc.js'),'utf8')+'\n  return {exportFullCheckpoint,importFullCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn');
fs.writeFileSync(output,source);
