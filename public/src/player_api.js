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
  // Legacy colourMovementPath partitions the path by remaining movement,
  // thereafter maximum movement, and known stop points. Project the same
  // turn numbers; never reveal unspotted enemies or future weather/fire.
  function plannedTurns(u) {
    if (!canAct(u.side) || !u.move_target_path_list?.length) return [];
    var graph=u.getSpottedMovementGraph();
    var path=Pathing.getPathFromPathList(graph,u.move_target_path_list);
    var movement=u.movement+(u.battle?1:0), turn=1, result=[];
    var target=path.at(-1), start=u.at();
    // A formerly valid queued route can now encounter known impassable
    // terrain/fire. Do not colour unreachable points beyond that obstruction.
    var fires=new Set(Query.getSpottedFires(u.side).map(f=>{var p=f.at();return p.x+','+p.y;}));
    var blocked=path.findIndex(p=>p.isWall()||fires.has(p.x+','+p.y));
    if(blocked>=0)path=path.slice(0,blocked);
    while(path.length){
      var partial=u.getMovementTurnPath(path,movement,target,start,false);
      if(partial){
        for(var p of partial)result.push({x:p.x,y:p.y,turn:turn});
        start=partial[partial.length-1];
        path=path.slice(partial.length);
      }else if(movement===u.max_movement){break;}
      movement=u.max_movement;turn++;
      if(movement<=0)break;
    }
    return result;
  }
  function ownUnit(u) {
    var turns=plannedTurns(u);
    return {
      id:u.id,name:u.name,type:u.type,side:u.side,at:point(u),
      quantity:u.quantity,active:u.getActive(),movement:u.movement,
      maxMovement:u.max_movement,supply:u.supply_remaining,maxSupply:u.max_supply,
      dissent:u.dissent,battle:!!u.battle,sprite:spriteOf(u),injured:u.injured,
      plannedTarget:u.move_target_path_list?.length ? coordinate(u.move_target_path_list.at(-1)) : null,
      plannedPath:(u.move_target_path_list||[]).map(coordinate),
      plannedThisTurn:turns.filter(p=>p.turn===1).map(coordinate),
      plannedTurns:turns,
      canPlan:canPlan(u,u.side),
      canQueue:canPlan(u,u.side)&&!!(u.move_target_path_list&&u.move_target_path_list.length)
    };
  }
  function seenUnit(u) {
    // Opponent observations deliberately omit private paths, supply, and plans.
    return {id:u.id,name:u.name,type:u.type,side:u.side,at:point(u),
      quantity:u.quantity,active:u.getActive(),sprite:spriteOf(u),battle:!!u.battle};
  }
  function legalActions(side,previous,freshGraph=false) {
    requireSide(side);
    if (Game.player_winner !== undefined || Game.turn !== side || Game.player !== side) return [];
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
        u.updatePossibleMoves();
        // Search resets scratch scores for each candidate. Known terrain,
        // fires and stop points do not change during this enumeration.
        // Keep retreat validation on its original independent graph.
        var context=freshGraph||u.battle?null:u.makePlanningContext();
        for (var p of u.possible_moves || []) {
          var at=point(p), here=point(u);
          if (at.x!==here.x || at.y!==here.y) {
            // The legacy reachability overlay is approximate: stress play
            // found advertised destinations rejected by both retreat and
            // ordinary path planning. Expose only actual executable orders.
            if (!u.planMovePath(at,false,context)) continue;
            actions.push({kind:'move',unitId:u.id,target:at});
          }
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
      own:Units.getFriendlyUnits(side).filter(u=>u.alive).map(ownUnit),
      recentBattles:(Game.battle_reports||[]).filter(b=>b.attacker===side||b.defender===side)
        .map(b=>({turn:b.turn,at:coordinate(b.at),winner:b.winner,
          ownUpdates:b.updates.filter(u=>u.side===side).map(u=>Object.assign({},u))})),
      enemies:Units.getEnemyUnits(side).filter(u=>u.alive&&visible(point(u))).map(seenUnit),
      actions:includeActions?legalActions(side,previousActions,freshGraph):[]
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
          unit.updatePossibleMoves();
          var here=point(unit);
          for (var p of unit.possible_moves||[]) {
            var at=point(p),move={kind:'move',unitId:unit.id,target:at};
            if ((at.x!==here.x||at.y!==here.y)&&matchingAction(move,command)) {
              candidate=move;break;
            }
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
