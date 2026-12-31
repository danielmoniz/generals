
    // This boundary supports only original game settings, not arbitrary
    // property injection into the old global Game object.
    if (!overrides || typeof overrides!=='object' || Array.isArray(overrides)) throw new Error('invalid-options');
    if (!runtimeOptions || typeof runtimeOptions!=='object' || Array.isArray(runtimeOptions) ||
        Object.keys(runtimeOptions).some(k=>k!=='recordTrace') ||
        (Object.hasOwn(runtimeOptions,'recordTrace')&&typeof runtimeOptions.recordTrace!=='boolean')) throw new Error('invalid-runtime-options');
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
  function observe(side){
    requireSide(side);
    return clone(PlayerAPI.observe(side));
  }
  function perform(side,command){
    requireSide(side);
    const value = clone(command);
    const result = clone(PlayerAPI.perform(side,value));
    log.push({side,command:value});
    if(value.kind==='endTurn' && Game.player_winner===undefined){
      // Refresh the newly active player's view using the real LOS system
      // before its legal move calculations, not an invented projection.
      Game.player=Game.turn;
      LineOfSight.handleLineOfSight(Game.player);
      Game.updatePossibleUnitMoves();
    }
    return result;
  }
  // Test-only omniscient snapshot. Never attach this object to client output.
  return {observe,perform,snapshot,trace,log};
