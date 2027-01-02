  // Versioned, data-only reconstruction for completed-turn boundaries.
  // No function serialization, component/event-handler guessing, or client access.
  const domainVersion=1;
  function domainActionDigest(){
    const text=JSON.stringify([observe(0).actions,observe(1).actions]);
    let h1=2166136261,h2=0x9e3779b9;for(let i=0;i<text.length;i++){const n=text.charCodeAt(i);h1=Math.imul(h1^n,16777619);h2=Math.imul(h2^n,2246822519);}return text.length+':'+(h1>>>0).toString(16)+':'+(h2>>>0).toString(16);
  }
  const entityFields={
    terrain:['is_supply_route','state','spotted','can_destroy','destroyed','visible','remaining_tile_supply','remaining_provided_supply','max_provided_supply','supplied_points','terrain_collected','owner','side','flammable','on_fire','burned','ruined','pillaged','sacked','supply_remaining','max_supply','provides_supply','supply_to_steal','move_difficulty','defense_bonus','sight_impedance'],
    unit:['alive','active','quantity','injured','movement','max_movement','max_supply','supply_remaining','is_supplied','happy','dissent','dissent_reasons','previous_dissent_reasons','replenished','replenishing','replenishing_supply','replenishing','stop','besieged','sieging','siege_id','losing_supply','starving','performed_actions','turn_action','action_choices','organized','charging','start_battle','start_siege_battle','battle','battle_side','lastMoveTarget','first_location','last_location','last_turn_location','start_location','last_moves','visible','z','move_target_path_list','move_target'],
    fire:['state','spotted','can_destroy','destroyed','visible','days_left','turn_started','will_spread','prob_extinguished_by_rain','prob_contained_by_rain'],
    indicator:['state','spotted','can_destroy','destroyed','visible','turn_started'],
    battle:['num_turns','attacking_side','defending_side','winning_side','end_battle','terrify_used','casualties','unit_updates','report_updates','retreated_units','visible','z']
  };
  const gameFields=['turn','turn_count','turns_played_locally','player','player_winner','turn_actions','battle_reports','terrain_difficulty','terrain_build_difficulty','terrain_difficulty_with_roads','terrain_build_difficulty_with_roads','terrain_supply','sight_grid','spotted'];
  const victoryFields=['will_to_fight','troop_values','farm_values','city_values','town_values','forest_values','time_values','aggression','time_left','ratio_to_win'];
  const dynamicTypes=new Set(['Fire','SimpleBattle','Flag','TownBeingSacked','CityBeingSacked']);
  const staticTypes=new Set(['Grass','Tree','Farm','City','Town','Water','Mountain','Hill','Road','Bridge']);
  // Fail closed if a new mutable field appears on a domain entity. Seeded
  // identity/configuration, known visual fields and explicitly rebuilt caches
  // are the only exclusions. This is a schema guard, not an exhaustive proof
  // of future rule changes (the rule hash remains a hard version boundary).
  const commonFields=['0','length','__c','x','y','z','w','h','visible','alpha','stats','_entityName','cached_as','_color','components','state_transforms'];
  const staticAndDerived={
    terrain:['type','height','location','build_over','colour','can_destroy','supply','max_supply_multiplier','base_type','capturable','parent','population','max_sight','passive_capture','capture_time','supply_range','farms','name','city_sides','flag','being_sacked'],
    unit:['side','id','type','name','location','rank','parent','best_dissent','special_abilities','max_supply_multiplier','max_sight','combat_ability','defensive_ability','pursuit_ability','retreat_ability','charge_ability','supply_usage','pillage_ability','dissent_improvement','dissent_improve_factor','dissent_degrade_factor','range','wind_multiplier','rain_multiplier','terrifying','possible_moves','move_target_path','last_move_target_path','movement_path','visible_enemies'],
    fire:[],indicator:[],battle:['type','attacker','attackers','defenders','new_units','retreat_constraints']
  };
  function auditDomainFields(e,kind){
    const allowed=new Set([...commonFields,...entityFields[kind],...staticAndDerived[kind]]);
    // Carthage's original unused special ability is a seeded boolean, not a
    // dynamic function or mutable rule. Check the precise faction/type value.
    if(kind==='unit'&&Game.factions[e.side]==='carthage'&&Factions.carthage.special_abilities.testtest[e.type.toLowerCase()]===true&&e.testtest===true&&e.stats.testtest===true)allowed.add('testtest');
    for(const [k,v]of Object.entries(e))if(typeof v!=='function'&&!allowed.has(k))throw Error('domain-unmapped-field:'+kind+':'+k);
  }

  function packDomain(v, omitFlag=false){
    if(v===undefined)return {$u:1};
    if(typeof v==='number'&&!Number.isFinite(v))return {$n:String(v)};
    if(v===null||['number','string','boolean'].includes(typeof v))return v;
    if(Array.isArray(v)){
      if(Object.keys(v).length!==v.length||Object.keys(v).some(k=>!/^\d+$/.test(k)))return {$a:v.length,e:Object.keys(v).map(k=>[k,packDomain(v[k],omitFlag)])};
      return v.map(x=>packDomain(x,omitFlag));
    }
    if(typeof v!=='object'||Object.getPrototypeOf(v)!==Object.prototype)throw Error('domain-nondata:'+typeof v+':'+v?.constructor?.name);
    const out={};for(const k of Object.keys(v)){if(omitFlag&&['flag','city_sides'].includes(k))continue;if(['__proto__','prototype','constructor','$u','$n','$a'].includes(k))throw Error('domain-key');try{out[k]=packDomain(v[k],omitFlag)}catch(e){throw Error(k+":"+e.message)}}return out;
  }
  function unpackDomain(v){
    if(v===null||typeof v!=='object')return v;
    if(Array.isArray(v))return v.map(unpackDomain);
    if(Object.hasOwn(v,'$u')){if(Object.keys(v).length!==1||v.$u!==1)throw Error('domain-tag');return undefined;}
    if(Object.hasOwn(v,'$n')){if(Object.keys(v).length!==1||!['NaN','Infinity','-Infinity'].includes(v.$n))throw Error('domain-number');return Number(v.$n);}
    if(Object.hasOwn(v,'$a')){if(!Number.isSafeInteger(v.$a)||v.$a<0||v.$a>4096||!Array.isArray(v.e)||Object.keys(v).length!==2)throw Error('domain-array');let a=new Array(v.$a);for(const [k,x]of v.e){if(!['undefined','attacker','defender'].includes(k)&&(!/^\d+$/.test(k)||Number(k)>=v.$a))throw Error('domain-array-key:'+k+':'+v.$a);a[k]=unpackDomain(x);}return a;}
    const out={};for(const [k,x]of Object.entries(v)){if(['__proto__','prototype','constructor'].includes(k))throw Error('domain-key');out[k]=unpackDomain(x);}return out;
  }
  function takeDomain(o,fields){const out={};for(const k of fields)if(Object.hasOwn(o,k))try{out[k]=packDomain(o[k],k==='spotted')}catch(e){throw Error(k+':'+e.message)}return out;}
  function putDomain(o,fields,data){if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!fields.includes(k)))throw Error('domain-fields');for(const k of fields){if(Object.hasOwn(data,k))o[k]=unpackDomain(data[k]);else delete o[k];}}
  function domainId(e){return e&&e.getId?e.getId():null;}
  function exportDomainCheckpoint(){
    if(!log.length||log.at(-1).command.kind!=='endTurn')throw Error('domain-boundary');
    const live=Crafty.debug(), dynamic=[],knownIds=new Set(),rows=[];
    const ref=e=>e&&domainId(e)!==null?domainId(e):null;
    const record=(e,kind)=>{auditDomainFields(e,kind);return {id:domainId(e),kind:e.cached_as,at:e.at(),data:takeDomain(e,entityFields[kind]),stats:packDomain(e.stats||{},true)};};
    for(const column of Game.terrain){let row=[];for(const e of column){const r=record(e,'terrain');r.flag=ref(e.flag);r.sack=ref(e.being_sacked);row.push(r);for(const x of [e.flag,e.being_sacked])if(x&&!live[ref(x)]&&!knownIds.has(ref(x))){ // Stale marker references remain in old terrain records.
      if(!dynamicTypes.has(x.cached_as))throw Error('domain-stale-marker');const d=record(x,'indicator');d.detached=true;d.flagSide=x.has('spr_city_flag_0')?0:x.has('spr_city_flag_1')?1:null;dynamic.push(d);knownIds.add(d.id);
    }}rows.push(row);}
    const units=Crafty('Unit').get().map(e=>{const r=record(e,'unit');r.unitId=e.id;r.pathVisual=!!e.movement_path;r.lastPath=e.last_move_target_path?.map(p=>({x:p.x,y:p.y}))??null;r.visibleEnemies=(e.visible_enemies||[]).filter(x=>live[ref(x)]).map(ref);return r;});
    for(const e of Object.values(live)){
      const kind=e.cached_as;if(!dynamicTypes.has(kind))continue;let r;
      if(kind==='SimpleBattle'){r=record(e,'battle');r.attackers=e.attackers.map(ref);r.defenders=e.defenders.map(ref);r.attacker=ref(e.attacker);r.newUnits=(e.new_units||[]).map(ref);r.retreat={location:packDomain(e.retreat_constraints.location),area:packDomain(e.retreat_constraints.area)};}
      else{r=record(e,kind==='Fire'?'fire':'indicator');if(kind==='Flag')r.flagSide=e.has('spr_city_flag_0')?0:e.has('spr_city_flag_1')?1:null;}
      dynamic.push(r);
    }
    dynamic.sort((a,b)=>a.id-b.id);
    return {version:domainVersion,rulesHash:RULES_HASH,seed,options:clone(overrides),throughSeq:log.length,counter:Crafty.domainCounter(),game:takeDomain(Game,gameFields),victory:takeDomain(Victory,victoryFields),rng:{seed:Random.seed,called:Random.called},weather:{wind:Game.weather.wind_dir.slice(),rain:Game.weather.rain},sight:packDomain(LineOfSight.points_in_sight),selected:ref(Game.selected),playerSelected:Array.from({length:2},(_,i)=>ref(Game.player_selected[i])),terrain:rows,units,dynamic,digest:checkpointDigest(),actionDigest:domainActionDigest()};
  }
  function importDomainCheckpoint(data,prefix,compactPrefix=[]){
    if(data.version!==domainVersion||data.rulesHash!==RULES_HASH||data.seed!==seed||JSON.stringify(data.options)!==JSON.stringify(overrides)||data.throughSeq!==prefix.length||prefix.at(-1)?.command.kind!=='endTurn'||!Number.isSafeInteger(data.counter)||data.counter<1)throw Error('domain-metadata');
    const initial=Object.assign({},Crafty.debug()),refs=new Map();for(const [id,e]of Object.entries(initial))refs.set(Number(id),e);
    const get=id=>id===null?undefined:refs.get(id);
    const need=id=>{const e=get(id);if(!e)throw Error('domain-entity-ref:'+id);return e;};
    if(data.terrain.length!==Game.terrain.length||data.terrain.some((row,x)=>row.length!==Game.terrain[x].length))throw Error('domain-map-size');
    const alive=new Set(data.units.map(u=>u.id));const dynIds=new Set(data.dynamic.filter(r=>!r.detached).map(r=>r.id));
    for(const e of Object.values(initial)){if((e.cached_as==='Unit'&&!alive.has(e.getId()))||(dynamicTypes.has(e.cached_as)&&!dynIds.has(e.getId())))Entity.destroy(e);}
    putDomain(Game,gameFields,data.game);putDomain(Victory,victoryFields,data.victory);Random.seed=data.rng.seed;Random.called=data.rng.called;Game.weather.wind_dir=data.weather.wind;Game.weather.rain=data.weather.rain;LineOfSight.points_in_sight=unpackDomain(data.sight);
    const putRecord=(e,r,kind)=>{if(e.cached_as!==r.kind||e.getId()!==r.id)throw Error('domain-entity-kind');e.at(r.at.x,r.at.y);const stats=unpackDomain(r.stats);if(kind==='unit'&&stats.testtest!==e.testtest)throw Error('domain-static-ability');e.stats=stats;putDomain(e,entityFields[kind],r.data);};
    for(const r of data.dynamic){
      if(!dynamicTypes.has(r.kind)||!Number.isSafeInteger(r.id)||r.id<1||r.id>=data.counter)throw Error('domain-dynamic');
      let e=get(r.id);if(e&&e.cached_as!==r.kind)throw Error('domain-id-collision');
      if(!e){Crafty.domainCounter(r.id);e=Entity.create(r.kind);if(e.getId()!==r.id)throw Error('domain-id-collision');refs.set(r.id,e);if(r.kind==='Flag'&&r.flagSide!==null)e.pickSide(r.flagSide);}
      const kind=r.kind==='SimpleBattle'?'battle':r.kind==='Fire'?'fire':'indicator';putRecord(e,r,kind);if(r.detached&&Crafty.debug()[r.id])Entity.destroy(e);
    }
    for(const row of data.terrain)for(const r of row){const e=Game.terrain[r.at.x]?.[r.at.y];if(!e||!staticTypes.has(r.kind))throw Error('domain-tile');
      // Map generation assigns supply-road identity before the match begins.
      // Preserve the explicit value, but do not let a checkpoint change it.
      const hasSupplyRoute=Object.hasOwn(e,'is_supply_route');
      if(hasSupplyRoute!==Object.hasOwn(r.data,'is_supply_route')||
        (hasSupplyRoute&&(typeof e.is_supply_route!=='boolean'||e.is_supply_route!==r.data.is_supply_route)))throw Error('domain-supply-route');
      putRecord(e,r,'terrain');e.flag=r.flag===null?undefined:need(r.flag);if(r.flag!==null)e.stats.flag=e.flag;if(e.city_sides)e.stats.city_sides=e.city_sides;if(r.sack!==null)e.being_sacked=need(r.sack);else delete e.being_sacked;}
    for(const r of data.units){let e=need(r.id);if(e.id!==r.unitId||e.cached_as!=='Unit'||!Crafty.debug()[r.id])throw Error('domain-unit');putRecord(e,r,'unit');e.possible_moves=[];e.movement_path=r.pathVisual?[]:undefined;e.visible_enemies=r.visibleEnemies.map(need);if(e.move_target_path_list?.length)e.move_target_path=Pathing.getPathFromPathList(e.getSpottedMovementGraph(),e.move_target_path_list);else delete e.move_target_path;if(r.lastPath?.length)e.last_move_target_path=Pathing.getPathFromPathList(e.getSpottedMovementGraph(),r.lastPath);else delete e.last_move_target_path;}
    for(const r of data.dynamic)if(r.kind==='SimpleBattle'){const e=need(r.id);e.attackers=r.attackers.map(need);e.defenders=r.defenders.map(need);e.attacker=get(r.attacker);e.new_units=r.newUnits.map(need);e.retreat_constraints=new RetreatConstraints(unpackDomain(r.retreat.location));e.retreat_constraints.area=unpackDomain(r.retreat.area);}
    Game.selected=data.selected===null?undefined:need(data.selected);Game.player_selected=data.playerSelected.map(id=>id===null?undefined:need(id));Game.finished_battles=[];Game.visible_possible_moves=[];
    Game.terrain_graph=new Graph(Game.terrain_difficulty);Game.terrain_build_graph=new Graph(Game.terrain_build_difficulty);Game.terrain_with_roads_graph=new Graph(Game.terrain_difficulty_with_roads);Game.terrain_build_with_roads_graph=new Graph(Game.terrain_build_difficulty_with_roads);Game.terrain_supply_graph=new Graph(Game.terrain_supply);
    Crafty.domainCounter(data.counter);Game.flushCaches();invalidateActions();log.push(...clone(prefix));completedTurns.push(...clone(compactPrefix));
    if(checkpointDigest()!==data.digest||domainActionDigest()!==data.actionDigest)throw Error('domain-digest-mismatch');
  }
