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
  function ownUnit(u) {
    return {
      id:u.id,name:u.name,type:u.type,side:u.side,at:point(u),
      quantity:u.quantity,active:u.getActive(),movement:u.movement,
      maxMovement:u.max_movement,supply:u.supply_remaining,
      dissent:u.dissent,battle:!!u.battle,
      plannedTarget:u.move_target ? {x:u.move_target.x,y:u.move_target.y} : null
    };
  }
  function seenUnit(u) {
    // Opponent observations deliberately omit private paths, supply, and plans.
    return {id:u.id,type:u.type,side:u.side,at:point(u),quantity:u.quantity,battle:!!u.battle};
  }
  function legalActions(side) {
    requireSide(side);
    if (Game.player_winner !== undefined || Game.turn !== side || Game.player !== side) return [];
    var actions = [{kind:'endTurn'}];
    for (var u of Units.getFriendlyUnits(side)) {
      if (!u.alive) continue;
      for (var action of u.getActionChoices()) {
        if (action !== 'siege') actions.push({kind:'unitAction',unitId:u.id,action:action});
      }
      u.updatePossibleMoves();
      for (var p of u.possible_moves || []) {
        var at=point(p), here=point(u);
        if (at.x!==here.x || at.y!==here.y) {
          actions.push({kind:'move',unitId:u.id,target:at});
        }
      }
      if (u.move_target_path_list && u.move_target_path_list.length) {
        actions.push({kind:'clearMove',unitId:u.id});
      }
    }
    return actions;
  }
  function observe(side) {
    requireSide(side);
    // Use the player's existing line-of-sight knowledge. Never fall back to
    // the complete opponent roster if the corresponding cache is unavailable.
    // Inactive players receive only own state and remembered terrain. A
    // stale cached sight mask is not permission to reveal current enemies.
    var sight=(Game.player===side && Game.turn===side) ? LineOfSight.getPointsInSight(side) : undefined;
    var visible = p => !Game.fog_of_war || visibleAt(sight,p);
    var terrain=Game.terrain.map(column=>column.map(t=>{
      var p=point(t);
      var result={type:t.type,visible:visible(p)};
      if (result.visible) {
        result.owner=t.owner===undefined?null:t.owner;
        result.fire=!!t.on_fire;
        result.pillaged=!!t.pillaged;
        result.ruined=!!t.ruined;
      } else if (t.spotted && t.spotted[side] && t.spotted[side].stats) {
        var known=t.spotted[side].stats;
        result.lastKnown={owner:known.owner===undefined?null:known.owner,pillaged:!!known.pillaged,ruined:!!known.ruined};
      }
      return result;
    }));
    return {
      side:side,turn:Game.turn,turnCount:Game.turn_count,
      winner:Game.player_winner===undefined?null:Game.player_winner,
      will:Victory.will_to_fight.slice(),
      weather:{rain:Game.weather.rain,wind:Game.weather.wind_dir.slice()},
      size:{width:Game.map_grid.width,height:Game.map_grid.height},
      terrain:terrain,
      own:Units.getFriendlyUnits(side).filter(u=>u.alive).map(ownUnit),
      enemies:Units.getEnemyUnits(side).filter(u=>u.alive&&visible(point(u))).map(seenUnit),
      actions:legalActions(side)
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
    if (Game.turn !== side || Game.player !== side) throw new Error('wrong-turn');
    var candidate=legalActions(side).find(action=>matchingAction(action,command));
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
      } else u.prepareMove(candidate.target.x,candidate.target.y);
    }
    return {accepted:true};
  }
  return {observe:observe,legalActions:legalActions,perform:perform};
})();
if(typeof module !== 'undefined' && typeof module.exports !== 'undefined') module.exports=PlayerAPI;
