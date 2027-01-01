
    // This boundary supports only original game settings, not arbitrary
    // property injection into the old global Game object.
    if (!overrides || typeof overrides!=='object' || Array.isArray(overrides)) throw new Error('invalid-options');
    if (!runtimeOptions || typeof runtimeOptions!=='object' || Array.isArray(runtimeOptions) ||
        Object.keys(runtimeOptions).some(k=>!['recordTrace','compactTurns'].includes(k)) ||
        (Object.hasOwn(runtimeOptions,'recordTrace')&&typeof runtimeOptions.recordTrace!=='boolean') ||
        (Object.hasOwn(runtimeOptions,'compactTurns')&&typeof runtimeOptions.compactTurns!=='boolean')) throw new Error('invalid-runtime-options');
    var settings = {};
    var options = Object.assign({
      map_size:'tiny', factions:['mongols','romans'],
      fog_of_war:true, line_of_sight_blocking:true, fire:true,
      live_off_land:true, dissent:true, render_possible_moves:true,
      enemy_movement:true, enemy_sight_lines:true
    },overrides);
    var booleanOptions=['fog_of_war','line_of_sight_blocking','fire','live_off_land','dissent',
      'render_possible_moves','enemy_movement','enemy_sight_lines','advanced_victory','city_based_supply','siege'];
    for (const [key,value] of Object.entries(overrides)) {
      if (booleanOptions.includes(key)) {
        if (typeof value!=='boolean') throw new Error('invalid-option:'+key);
      } else if (key==='map_size') {
        if (!Object.hasOwn(new Options().getDefaultOptions().map_sizes,value)) throw new Error('invalid-map-size');
      } else if (key==='factions') {
        if (!Array.isArray(value) || value.length!==2 || !value.every(name=>typeof name==='string'&&Object.hasOwn(Factions,name)&&!Factions[name].disabled&&Array.isArray(Factions[name].units))) throw new Error('invalid-factions');
      } else if (key==='location') {
        if (typeof value!=='string' || !Object.hasOwn(locations,value) || !locations[value].ground || !locations[value].climate) throw new Error('invalid-location');
      } else throw new Error('unsupported-option:'+key);
    }
    if (options.siege===true) throw new Error('siege-disabled');
    // The legacy component's legal move generation is tied to this flag.
    if (!options.render_possible_moves) throw new Error('render_possible_moves-required');
    if(typeof options.location==='string') options.location=locations[options.location];
    new Options().setOptions(options, settings);
    var randomWas=Math.random;
    var mapSeed=seed;
    Math.random=function(){return (mapSeed=(Math.imul(mapSeed,1664525)+1013904223)>>>0)/4294967296;};
    var map = new MapCreator().buildNewMap(settings);
    var randomSeed = Math.ceil(Math.random()*1000000);
    Math.random=randomWas;
    Game.player=0;
    Game.start(Game.types.ONLINE, settings, map, null, randomSeed);
    Game.nextTurn();

  const clone = value => JSON.parse(JSON.stringify(value));
  const log = [];
  const trace = [];
  const completedTurns = [];
  let compactFailure = false;
  function snapshot(){
    return clone({
      turn:Game.turn_count,side:Game.turn,rng:{seed:Random.seed,count:Random.called},
      weather:{rain:Game.weather.rain,wind:Game.weather.wind_dir.slice()},
      winner:Game.player_winner??null,will:Victory.will_to_fight.slice(),
      units:Crafty('Unit').get().map(u=>({id:u.id,side:u.side,type:u.type,at:u.at(),quantity:u.quantity,
        injured:u.injured,supply:u.supply_remaining,maxSupply:u.max_supply,dissent:u.dissent,
        movement:u.movement,alive:u.alive,battle:!!u.battle,
        battleSide:u.battle_side??null,path:u.move_target_path_list??[],lastMoves:u.last_moves??[],actions:u.performed_actions??[]}))
        .sort((a,b)=>String(a.id).localeCompare(String(b.id))),
      terrain:Game.terrain.map(row=>row.map(t=>({type:t.type,owner:t.owner??null,fire:!!t.on_fire,
        burned:!!t.burned,pillaged:!!t.pillaged,supply:t.remaining_tile_supply??null,flammable:!!t.flammable,
        sacked:!!t.sacked,ruined:!!t.ruined,side:t.side??null,providedSupply:t.remaining_provided_supply??null}))),
      battles:Crafty('Battle').get().map(b=>({at:b.at(),turns:b.num_turns,attackingSide:b.attacking_side,
        defenders:(b.defenders||[]).map(u=>u.id).sort(),attackers:(b.attackers||[]).map(u=>u.id).sort()}))
        .sort((a,b)=>a.at.x-b.at.x||a.at.y-b.at.y),
      fires:Crafty('Fire').get().filter(f=>!f.destroyed).map(f=>({at:f.at(),days:f.days_left,
        started:f.turn_started,spread:f.will_spread??null})).sort((a,b)=>a.at.x-b.at.x||a.at.y-b.at.y)
    });
  }
  // Diagnostics are useful in local parity tests but not retained by the
  // authoritative production room. snapshot() remains a private test hook.
  if(runtimeOptions.recordTrace!==false){
    var originalNextTurn=Game.nextTurn;
    Game.nextTurn=function(){var result=originalNextTurn.apply(this,arguments);trace.push(snapshot());return result;};
    trace.push(snapshot());
  }
  function requireSide(side){
    if(side!==0&&side!==1) throw new Error('invalid-side');
  }
  // Cached player projections are never reused across a game-state mutation.
  // Route-only commands alter a unit's private queued path, not legal moves.
  // Regenerate the full view (including path and clear route) but reuse the
  // active side's expensive legal action enumeration for that one case.
  const actionCache=[null,null];
  function invalidateActions(){actionCache.fill(null);}
  function observe(side,uncached=false){
    requireSide(side);
    const view=clone(PlayerAPI.observe(side,true,uncached?null:actionCache[side],uncached));
    // Copy the array/objects so a consumer cannot mutate cached legal choices.
    actionCache[side]=clone(view.actions);
    return view;
  }
  // A deterministic non-cryptographic corruption/parity check over the
  // rule snapshot and side-specific knowledge. The original chronological
  // event log is retained; a failed check rejects the compact replay.
  function checkpointDigest(){
    const text=JSON.stringify([
      snapshot(),PlayerAPI.observe(0,false),PlayerAPI.observe(1,false),
      Game.spotted,LineOfSight.points_in_sight
    ]);
    let h1=2166136261,h2=0x9e3779b9;
    for(let i=0;i<text.length;i++){
      const n=text.charCodeAt(i);
      h1=Math.imul(h1^n,16777619);
      h2=Math.imul(h2^n,2246822519);
    }
    return text.length+':'+(h1>>>0).toString(16)+':'+(h2>>>0).toString(16);
  }
  function refreshPerspective(){
    if(Game.player_winner===undefined){
      Game.player=Game.turn;
      LineOfSight.handleLineOfSight(Game.player);
      Game.updatePossibleUnitMoves();
    }
  }
  function perform(side,command){
    requireSide(side);
    const value = clone(command);
    if(!['move','planMove','queueMove','clearMove'].includes(value?.kind))invalidateActions();
    let payload=null;
    if(runtimeOptions.compactTurns===true&&!compactFailure&&value?.kind==='endTurn'&&
        Game.turn===side&&Game.player===side&&Game.player_winner===undefined){
      try{payload=clone(Game.saveOnline());}catch{compactFailure=true;}
    }
    const turn = Game.turn_count;
    const result = clone(PlayerAPI.perform(side,value));
    log.push({side,command:value});
    if(value.kind==='endTurn'){
      refreshPerspective();
      if(payload){
        // Optional checkpoint construction must never prevent the already
        // accepted gameplay action. Keep only a contiguous usable prefix.
        try{completedTurns.push({side,turn,throughSeq:log.length,payload,digest:checkpointDigest()});}
        catch{compactFailure=true;}
      }
    }
    return result;
  }
  // Trusted server-generated turn payloads ONLY. Never call this on input
  // supplied by a player (it contains raw movement paths).
  function applyCompletedTurn(record, originalActions){
    invalidateActions();
    requireSide(record.side);
    if(record.side!==Game.turn||record.side!==Game.player||record.turn!==Game.turn_count||
      record.throughSeq!==log.length+originalActions.length||
      !originalActions.length||originalActions.at(-1).command.kind!=='endTurn'||
      !originalActions.every((e,i)=>e.side===record.side&&
        (i===originalActions.length-1||['move','planMove','queueMove','clearMove','unitAction'].includes(e.command.kind)))||
      Game.player_winner!==undefined) throw new Error('invalid-compact-turn');
    const payload=record.payload;
    if(!payload||typeof payload!=='object'||Array.isArray(payload)||
      !payload.moves||typeof payload.moves!=='object'||Array.isArray(payload.moves)||
      typeof record.digest!=='string') throw new Error('invalid-compact-turn');
    const actions=originalActions.filter(e=>e.command.kind==='unitAction')
      .map(e=>({action:e.command.action,unit_id:e.command.unitId}));
    if(JSON.stringify(payload.actions||[])!==JSON.stringify(actions))throw new Error('invalid-compact-turn');
    const ownIds=Units.getFriendlyUnits(record.side).map(u=>u.id).sort();
    if(JSON.stringify(Object.keys(payload.moves).sort())!==JSON.stringify(ownIds))throw new Error('invalid-compact-turn');
    for(const entry of Object.values(payload.moves)){
      if(!entry||typeof entry!=='object'||Array.isArray(entry)||
        Object.keys(entry).some(k=>k!=='move_target_path_list'))throw new Error('invalid-compact-turn');
      if(entry.move_target_path_list!==undefined){
        if(!Array.isArray(entry.move_target_path_list)||
          entry.move_target_path_list.some(p=>!p||!Number.isInteger(p.x)||!Number.isInteger(p.y)||
            p.x<0||p.y<0||p.x>=Game.map_grid.width||p.y>=Game.map_grid.height))throw new Error('invalid-compact-turn');
      }
    }
    Game.loadOnline(clone(payload));
    Action.perform('next_turn');
    refreshPerspective();
    if(checkpointDigest()!==record.digest)throw new Error('compact-checkpoint-mismatch');
    log.push(...clone(originalActions));
    completedTurns.push(clone(record));
  }
  // Private internal diagnostics and trusted replay data; do not return this
  // object or compact payloads to a client.
  return {exportDomainCheckpoint,importDomainCheckpoint,observe,perform,snapshot,trace,log,completedTurns,applyCompletedTurn,get compactFailure(){return compactFailure;}};
