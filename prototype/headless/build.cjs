// Build a worker-compatible, per-match lexical closure from the vendored
// classic browser scripts. No runtime eval, VM, network, or browser required.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const publicDir = path.resolve(__dirname, '../../public');
const source = name => fs.readFileSync(path.join(publicDir, name), 'utf8');
const craftySource = source('lib/crafty.js');
const startCore = '9:[function(require,module,exports){';
const endCore = '},{"./version":28}],10:[function(require,module,exports){';
let core = craftySource.split(startCore)[1]?.split(endCore)[0];
if (!core || core.split('module.exports = Crafty;').length!==2) throw new Error('Unexpected Crafty bundle; update core extraction');
// Only the headless adapter exposes the deterministic allocator. Constructors
// and event registrations still run through Crafty's normal component API.
core=core.replace('module.exports = Crafty;','Crafty.domainCounter=function(value){if(value!==undefined)GUID=value;return GUID;};\nmodule.exports = Crafty;');
const files = [
  'lib/perlin.js','lib/astar.js','data/locations.js','data/factions.js',
  'data/instructions.js','src/entity.js','src/component.js','src/action.js',
  'src/random.js','game.js','src/route_planner.js','src/pathing.js','src/retreat_constraints.js',
  'src/enemy_moves.js','src/map_creator.js','src/weather.js','src/utility.js',
  'src/gui.js','src/victory.js','src/dissent.js','src/query.js','src/stats.js',
  'src/line_of_sight_blocking.js','src/line_of_sight.js','src/supply.js',
  'src/options.js','src/units.js','src/components.js','src/components/unit.js',
  'src/components/battle.js','src/components/terrain.js','src/data_tools.js',
  'src/components/unit_data.js','src/components/terrain_data.js','src/state.js',
  'src/scenes.js','src/player_api.js'
];
const output = process.argv[2] || path.join(__dirname, 'generated.mjs');
const parts = [
  '// Generated from original game sources by prototype/headless/build.cjs; do not edit.',
  'export function createMatch(seed=42, overrides={}, runtimeOptions={}) {',
  "if (!Number.isSafeInteger(seed) || seed<0 || seed>0xffffffff) throw new Error('seed out of range');",
  // Classic script implicit globals stay local to this match, never Workers global.
  'var Noise, Pathfind, Battle, remaining_color, attackers_active, defenders_active, Game, Pathing, Victory, LineOfSight, LineOfSightBlocking, initState;',
  'var window = {}, module, require, define;',
  'var Math = Object.create(globalThis.Math);',
  'var noop=()=>{}; var console={log:noop,time:noop,timeEnd:noop,warn:noop,error:noop};',
  '(function(require,module,exports){'+core+'\n})(function(){return "0.6.2"}, {exports:{}}, {});',
  'var Crafty=window.Crafty;',
  fs.readFileSync(path.join(__dirname,'presentation.js'),'utf8'),
];
for (const file of files) {
  let code=source(file);
  if(file==='lib/perlin.js'){
    if(!code.includes('})(this);'))throw new Error('Perlin global wrapper changed');
    code=code.replace('})(this);','})(window);')+'\nvar noise=window.noise;';
  }
  if(file==='lib/astar.js')code+='\nvar astar=window.astar,Graph=window.Graph,Score=window.Score;';
  if(file==='src/pathing.js')code=code.replace('this.Pathing = Pathing','window.Pathing = Pathing');
  if(file==='src/components/battle.js')code=code.replace('this.BattleData =','window.BattleData =');
  parts.push('// Source: '+file+'\n'+code);
}
parts.push(fs.readFileSync(path.join(__dirname,'domain-checkpoint.js'),'utf8'));
parts.push(fs.readFileSync(path.join(__dirname,'match-interface.js'),'utf8'));
parts.push('}\nexport function restoreMatch(seed,options,log,runtimeOptions){const m=createMatch(seed,options,runtimeOptions);for(const {side,command} of log)m.perform(side,command);return m;}');
parts.push(`
export function restoreCompactMatch(seed,options,log,completedTurns,runtimeOptions){
  const match=createMatch(seed,options,runtimeOptions);
  let offset=0;
  for(const record of completedTurns){
    if(!Number.isSafeInteger(record.throughSeq)||record.throughSeq<=offset||record.throughSeq>log.length)throw new Error('invalid-compact-turn');
    match.applyCompletedTurn(record,log.slice(offset,record.throughSeq));
    offset=record.throughSeq;
  }
  for(const {side,command} of log.slice(offset))match.perform(side,command);
  return match;
}`);
parts.push(`
export function restoreDomainMatch(seed,options,log,completedTurns,checkpoint,runtimeOptions){
  const match=createMatch(seed,options,runtimeOptions);
  const through=checkpoint.throughSeq;
  if(!Number.isSafeInteger(through)||through<=0||through>log.length)throw Error('domain-sequence');
  const prefix=completedTurns.filter(r=>r.throughSeq<=through);
  if(!prefix.length||prefix.at(-1).throughSeq!==through)throw Error('domain-compact-prefix');
  match.importDomainCheckpoint(checkpoint,log.slice(0,through),prefix);
  for(const {side,command} of log.slice(through))match.perform(side,command);
  return match;
}`);
var sourceText=parts.join('\n;\n')+'\n';
const hash=crypto.createHash('sha256').update(sourceText).digest('hex');
fs.writeFileSync(output,sourceText+'export const RULES_HASH='+JSON.stringify(hash)+';\n');
