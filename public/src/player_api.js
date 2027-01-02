/*
 * Shared player-facing command/observation contract. All gameplay is performed
 * by existing game/component functions; do not implement game rules here.
 * This API is a local adapter, not an authentication or network boundary.
 */
var PlayerAPI = (function() {
  function requireSide(side) {
    if (side !== 0 && side !== 1) throw new Error('invalid-side');
  }
  function point(entity) {
    var p = entity.at();
    return {x:p.x,y:p.y};
  }
  function visibleAt(points, p) {
    return !!(points && points[p.x] && points[p.x][p.y]);
  }
  function coordinate(p) {
    return {x:p.x,y:p.y};
  }
  function canAct(side) {
    return Game.player_winner===undefined && Game.turn===side && Game.player===side;
  }
  function spriteOf(u) {
    var faction=Game.faction_data[Game.factions[u.side]];
    return faction && faction.sprites && faction.sprites[u.type] || null;
  }
  function canPlan(u,side) {
    return canAct(side) && u.alive && u.side===side && u.movement>0;
  }
  // The original army info panel reads these exact current unit properties
  // (output.js: buildUnitInfo). Return only for one's own armies. Combat
  // bonuses and settlement stocks are situational; these are base ratings.
  function armyStats(u) {
    return {
      attack:u.combat_ability,defense:u.defensive_ability,sightRadius:u.max_sight,
      pillagePerActive:u.pillage_ability*Game.supply_steal_factor,
      supplyPerTroop:u.supply_usage,supplyUsePerTurn:u.quantity*u.supply_usage,
      specialAbilities:u.special_abilities.slice(),
      mood:Game.dissent?{status:Dissent.getStatus(u.dissent),
        reasons:Array.from(new Set(u.dissent_reasons||[])),
        // Original Pretty.Dissent.getImprovementText labels a non-zero
        // dissent score with no current reasons as improving.
        improving:u.dissent>0&&!(u.dissent_reasons||[]).length}:null
    };
  }
  // Legacy colourMovementPath partitions the path by remaining movement,
  // thereafter maximum movement, and known stop points. Project the same
  // turn numbers; never reveal unspotted enemies or future weather/fire.
  function ownUnit(u,known) {
    var planningUnit=known?u.getPlanningUnit():null;
    var turns=known?RoutePlanner.plannedTurns(known,planningUnit,planningUnit.plannedPath):[];
    return {
      id:u.id,name:u.name,type:u.type,side:u.side,at:point(u),
      quantity:u.quantity,active:u.getActive(),movement:u.movement,
      maxMovement:u.max_movement,supply:u.supply_remaining,maxSupply:u.max_supply,
      dissent:u.dissent,battle:!!u.battle,sprite:spriteOf(u),injured:u.injured,armyStats:armyStats(u),
      plannedTarget:u.move_target_path_list?.length ? coordinate(u.move_target_path_list.at(-1)) : null,
      plannedPath:(u.move_target_path_list||[]).map(coordinate),
      plannedThisTurn:turns.filter(p=>p.turn===1).map(coordinate),
      plannedTurns:turns,retreatBlocks:known?planningUnit.retreatBlocks:[],
      canPlan:canPlan(u,u.side),
      canQueue:canPlan(u,u.side)&&!!(u.move_target_path_list&&u.move_target_path_list.length)
    };
  }
  function seenUnit(u) {
    // Opponent observations deliberately omit private paths, supply, and plans.
    return {id:u.id,name:u.name,type:u.type,side:u.side,at:point(u),
      quantity:u.quantity,active:u.getActive(),sprite:spriteOf(u),battle:!!u.battle};
  }
  function legalActions(side,previous,freshGraph=false,known) {
    requireSide(side);
    if (Game.player_winner !== undefined || Game.turn !== side || Game.player !== side) return [];
    known=known||Units.knownMovementProjection(side);
    var actions = [{kind:'endTurn'}];
    // Only callers that have performed exclusively route edits may supply
    // prior actions. Those edits change no movement budget, unit position,
    // terrain, visible enemy or action choice. The clear-route action is the
    // sole exception, and is regenerated for each own unit below.
    var priorByUnit=null;
    if (previous) {
      priorByUnit=new Map();
      for(var a of previous){
        if(a.unitId===undefined||a.kind==='clearMove')continue;
        if(!priorByUnit.has(a.unitId))priorByUnit.set(a.unitId,[]);
        priorByUnit.get(a.unitId).push(a);
      }
    }

    for (var u of Units.getFriendlyUnits(side)) {
      if (!u.alive) continue;
      if(priorByUnit) {
        actions.push(...(priorByUnit.get(u.id)||[]));
      } else {
        for (var action of u.getActionChoices()) {
          if (action !== 'siege') actions.push({kind:'unitAction',unitId:u.id,action:action});
        }
        // Same known-state, one-turn reachability as the actual route planner.
        // No approximate legacy overlay or hidden-state enumeration.
        for (var at of RoutePlanner.reachableThisTurn(known,u.getPlanningUnit())) {
          actions.push({kind:'move',unitId:u.id,target:at});
        }
      }
      if (u.move_target_path_list && u.move_target_path_list.length) {
        actions.push({kind:'clearMove',unitId:u.id});
      }
    }
    return actions;
  }
  function overlays(side, visible) {
    var result={enemyMoves:[],retreatBlocks:[],supplyReach:[],citySupplyEnabled:!!Game.city_based_supply};
    if (!canAct(side)) return result;
    // Match the original movement-arrow convention, but emit only segments
    // with both endpoints currently visible, and no opponent path/identity.
    var seenArrows=new Set();
    for (var enemy of Units.getEnemyUnits(side)) {
      var path=[enemy.start_location].concat(enemy.last_moves||[]);
      for(var i=1;i<path.length;i++){
        var a=path[i-1],b=path[i];
        if(!a||!b||!visible(a)||!visible(b))continue;
        var directions=EnemyMoves.getMovementArrowFromAdjacentPoints(a,b);
        if(!directions)continue;
        for(var j=0;j<2;j++){
          var point=j===0?a:b,direction=directions[j],key=point.x+','+point.y+','+direction;
          if(!seenArrows.has(key)){seenArrows.add(key);result.enemyMoves.push({at:coordinate(point),direction:direction});}
        }
      }
    }
    var seenBlocks=new Set();
    for(var unit of Units.getFriendlyUnits(side)){
      if(!unit.battle)continue;
      var battle=unit.isBattlePresent();
      if(!battle)continue;
      var constraint=battle.getRetreatConstraints(unit.at());
      var here=unit.at();
      for(var blocked of constraint.getAdjacentBlockedSpaces(unit.battle_side,Game.map_grid)){
        if(!visible(blocked))continue;
        var direction=constraint.relativeToCardinalDirection(constraint.getArrayDirection(blocked));
        var key=blocked.x+','+blocked.y+','+direction;
        if(!seenBlocks.has(key)){seenBlocks.add(key);result.retreatBlocks.push({at:coordinate(blocked),direction:direction});}
      }
    }
    if (Game.city_based_supply) {
      var area=Supply.getCitySupplyArea(side,false,undefined,true);
      for(var x in area)for(var y in area[x]){
        var p={x:Number(x),y:Number(y)};
        if(area[x][y]&&visible(p))result.supplyReach.push(p);
      }
    }
    return result;
  }
  function activeBattles(side,visible){
    var result=[];
    for(var battle of Crafty('Battle').get()){
      var at=point(battle),participants=(battle.attackers||[]).concat(battle.defenders||[])
        .filter(u=>u&&u.alive&&u.battle&&u.at().x===at.x&&u.at().y===at.y);
      // Participation is the authorization boundary, not simply map sight.
      // The inactive fogged side can know its own battle but not the current
      // live enemy composition. Never use old sight caches here.
      if(!participants.some(u=>u.side===side))continue;
      var updates=(battle.unit_updates?.length?battle.unit_updates:battle.report_updates||[]).slice(-20);
      function summarize(groupSide){
        var units=participants.filter(u=>u.side===groupSide).map(u=>({id:u.id,name:u.name,type:u.type,
          active:u.getActive(),injured:u.quantity-u.getActive(),quantity:u.quantity,
          ...(typeof u.rank==='string'||Number.isFinite(u.rank)?{rank:u.rank}:{})}));
        var role=groupSide===battle.attacking_side?Battle.ATTACKER:Battle.DEFENDER;
        var loss=battle.casualties?.[role];
        return {side:groupSide,role:role,active:units.reduce((n,u)=>n+u.active,0),
          injured:units.reduce((n,u)=>n+u.injured,0),quantity:units.reduce((n,u)=>n+u.quantity,0),
          casualties:Number.isFinite(loss)?loss:null,units:units,
          updates:updates.filter(u=>u.side===groupSide&&(groupSide===side||units.some(visibleUnit=>visibleUnit.name===u.name))).map(u=>({name:u.name,event:u.event,alive:u.alive,
            quantity:u.quantity,active:u.active,injured:u.injured}))};
      }
      var own=summarize(side),opponent=visible(at)?summarize(1-side):null;
      result.push({at:at,rounds:battle.num_turns,own:own,opponent:opponent});
    }
    return result.sort((a,b)=>a.at.x-b.at.x||a.at.y-b.at.y);
  }
  function observe(side,includeActions=true,previousActions,freshGraph=false) {
    requireSide(side);
    // Use the player's existing line-of-sight knowledge. Never fall back to
    // the complete opponent roster if the corresponding cache is unavailable.
    // Inactive players receive only own state and remembered terrain. A
    // stale cached sight mask is not permission to reveal current enemies.
    var sight=(Game.player===side && Game.turn===side) ? LineOfSight.getPointsInSight(side) : undefined;
    var visible = p => !Game.fog_of_war || visibleAt(sight,p);
    function knownFields(stats) {
      return {owner:stats.owner===undefined?null:stats.owner,
        fire:!!stats.on_fire,pillaged:!!stats.pillaged,ruined:!!stats.ruined,
        burned:!!stats.burned,sacked:!!stats.sacked};
    }
    var terrain=Game.terrain.map(column=>column.map(t=>{
      var p=point(t);
      // Initial map geography was already public in the original match.
      // The road artwork is the original scene's resolved sprite choice,
      // not a second road-connection algorithm. Dynamic state stays scoped.
      var road=Game.roads[p.x] && Game.roads[p.x][p.y];
      var result={type:t.type,name:t.name||null,height:Game.height_map[p.x][p.y],
        passable:t.has('Passable'),road:!!road,
        roadSprite:Game.road_sprites&&Game.road_sprites[p.x]&&Game.road_sprites[p.x][p.y]||null,
        supplyRoute:!!(road&&road.is_supply_route),visible:visible(p)};
      if (result.visible) {
        Object.assign(result,knownFields(t));
        if (t.has('Settlement')) {
          result.population=t.population;
          result.supply=t.supply_remaining;
        }
      } else if (t.spotted && t.spotted[side] && t.spotted[side].stats) {
        var known=t.spotted[side].stats;
        result.lastKnown=knownFields(known);
        if (t.has('Settlement')) {
          result.lastKnown.population=known.population;
          result.lastKnown.supply=known.supply_remaining;
        }
      }
      return result;
    }));
    var known=canAct(side)?Units.knownMovementProjection(side):null;
    return {
      side:side,turn:Game.turn,turnCount:Game.turn_count,
      winner:Game.player_winner===undefined?null:Game.player_winner,
      will:Victory.will_to_fight.slice(),
      weather:{rain:Game.weather.rain,wind:Game.weather.wind_dir.slice()},
      size:{width:Game.map_grid.width,height:Game.map_grid.height},
      factions:Game.factions.slice(),
      ground:Game.location.ground?Object.assign({},Game.location.ground):null,
      capabilities:{surrender:Game.player_winner===undefined,planMove:canAct(side),queueMove:canAct(side)},
      terrain:terrain,
      overlays:overlays(side,visible),
      planning:known,
      own:Units.getFriendlyUnits(side).filter(u=>u.alive).map(u=>ownUnit(u,known)),
      activeBattles:activeBattles(side,visible),
      recentBattles:(Game.battle_reports||[]).filter(b=>b.attacker===side||b.defender===side)
        .map(b=>({turn:b.turn,at:coordinate(b.at),winner:b.winner,
          ownUpdates:b.updates.filter(u=>u.side===side).map(u=>Object.assign({},u))})),
      enemies:Units.getEnemyUnits(side).filter(u=>u.alive&&visible(point(u))).map(seenUnit),
      actions:includeActions?legalActions(side,previousActions,freshGraph,known):[]
    };
  }
  function matchingAction(candidate, command) {
    if (!command || typeof command !== 'object' || Array.isArray(command)) return false;
    if (candidate.kind !== command.kind || candidate.unitId !== command.unitId) return false;
    var keys=Object.keys(command).sort().join(',');
    if(candidate.kind==='move') {
      return keys==='kind,target,unitId' && command.target && typeof command.target==='object' &&
        Object.keys(command.target).sort().join(',')==='x,y' &&
        command.target.x===candidate.target.x && command.target.y===candidate.target.y;
    }
    if(candidate.kind==='unitAction') return keys==='action,kind,unitId' && candidate.action===command.action;
    if(candidate.kind==='clearMove') return keys==='kind,unitId';
    return keys==='kind';
  }
  function perform(side, command) {
    requireSide(side);
    if (Game.player_winner !== undefined) throw new Error('game-over');
    if (command&&typeof command==='object'&&!Array.isArray(command)&&command.kind==='surrender') {
      if (Object.keys(command).sort().join(',')!=='kind') throw new Error('invalid-action');
      // The legacy multiplayer server allows either side to surrender even
      // while waiting for their opponent. A room authenticates the side.
      if (Game.type===Game.types.ONLINE && typeof socket!=='undefined' && socket) {
        if (Game.player!==side) throw new Error('invalid-action');
        socket.emit('surrender');
      } else {
        Game.end(1-side);
        Game.flushCaches();
      }
      return {accepted:true};
    }
    if (Game.turn !== side || Game.player !== side) throw new Error('wrong-turn');
    if (command&&typeof command==='object'&&!Array.isArray(command)&&
        (command.kind==='planMove'||command.kind==='queueMove')) {
      var keys=Object.keys(command).sort().join(',');
      var target=command.target;
      if (keys!=='kind,target,unitId'||!target||typeof target!=='object'||Array.isArray(target)||
          Object.keys(target).sort().join(',')!=='x,y'||
          !Number.isInteger(target.x)||!Number.isInteger(target.y)) throw new Error('invalid-action');
      var unit=Units.getFriendlyUnits(side).find(u=>u.id===command.unitId);
      var queue=command.kind==='queueMove';
      if (!unit||!canPlan(unit,side)||(queue&&!(unit.move_target_path_list&&unit.move_target_path_list.length))) throw new Error('invalid-action');
      var here=point(unit);
      if(target.x===here.x&&target.y===here.y) throw new Error('invalid-action');
      // Original path solver rejects impassable, spotted fire, unreachable
      // routes or invalid retreat constraints without consulting hidden units.
      if (!unit.prepareMove(target.x,target.y,false,queue)) throw new Error('invalid-action');
      return {accepted:true};
    }
    // Validate the one submitted atomic command against original choices,
    // rather than recomputing every other unit's paths for each request.
    var candidate=null;
    if (matchingAction({kind:'endTurn'},command)) candidate={kind:'endTurn'};
    else if (command&&typeof command==='object'&&!Array.isArray(command)) {
      var unit=Units.getFriendlyUnits(side).find(u=>u.id===command.unitId&&u.alive);
      if (unit) {
        if (command.kind==='unitAction' && command.action!=='siege' &&
            unit.getActionChoices().includes(command.action) &&
            matchingAction({kind:'unitAction',unitId:unit.id,action:command.action},command)) {
          candidate=command;
        } else if (command.kind==='clearMove' && unit.move_target_path_list?.length &&
            matchingAction({kind:'clearMove',unitId:unit.id},command)) {
          candidate=command;
        } else if (command.kind==='move') {
          var known=Units.knownMovementProjection(side);
          for (var at of RoutePlanner.reachableThisTurn(known,unit.getPlanningUnit())) {
            var move={kind:'move',unitId:unit.id,target:at};
            if (matchingAction(move,command)){candidate=move;break;}
          }
        }
      }
    }
    if (!candidate) throw new Error('invalid-action');
    if(candidate.kind==='endTurn') {
      if (Game.type===Game.types.ONLINE) Action.perform('next_turn');
      else {
        Game.nextTurn();
        if (Game.player_winner===undefined && Game.turn%1!==0) Game.nextTurn();
      }
    } else {
      var u=Units.getFriendlyUnits(side).find(u=>u.id===candidate.unitId);
      if(candidate.kind==='unitAction') Action.perform('unit_action',u,candidate.action);
      else if(candidate.kind==='clearMove') {
        var here=point(u); u.prepareMove(here.x,here.y);
      } else if (!u.prepareMove(candidate.target.x,candidate.target.y)) throw new Error('invalid-action');
    }
    return {accepted:true};
  }
  return {observe:observe,legalActions:legalActions,perform:perform};
})();
if(typeof module !== 'undefined' && typeof module.exports !== 'undefined') module.exports=PlayerAPI;
