
var MovementRoute = typeof require !== 'undefined' ? require('./route_planner') : RoutePlanner;
var Units = {

  flushCaches: function() {
    this.units_by_side = {};
    this.visible_enemy_units = {};
  },

  getUnitsBySide: function(side, units) {
    if (side === undefined) throw new Error('MissingParam', 'Must specify a side.');

    if (units === undefined) units = Entity.get('Unit');
    var friendly_units = [];
    var enemy_units = [];
    for (var i=0; i<units.length; i++) {
      if (units[i].side == side) {
        friendly_units.push(units[i]);
      } else {
        enemy_units.push(units[i]);
      }
    }
    var units_by_side = {};
    units_by_side = {
      friendly: friendly_units,
      enemy: enemy_units,
      turn: Game.turn,
    };
    return units_by_side;
  },

  getFriendlyUnits: function(side, units) {
    return this.getUnitsBySide(side, units).friendly;
  },

  getEnemyUnits: function(side, units) {
    return this.getUnitsBySide(side, units).enemy;
  },

  getAllUnits: function() {
    return Entity.get('Unit');
  },

  getPresentUnits: function(location) {
    var present_units = [];
    var units = Entity.get('Unit');
    for (var i=0; i < units.length; i++) {
      if (units[i].isAtLocation(location)) {
        present_units.push(units[i]);
      }
    }
    return present_units;
  },

  getPresentEnemyUnits: function(location, side) {
    var present_units = this.getPresentUnits(location);
    return this.getEnemyUnits(side, present_units);
  },

  getTotalTroops: function(units) {
    var total = {
      0: { active: 0, injured: 0, total: 0 },
      1: { active: 0, injured: 0, total: 0 },
    };
    for (var i in units) {
      var unit = units[i];
      total[unit.side]['active'] += unit.getActive();
      total[unit.side]['injured'] += unit.quantity - unit.getActive();
      total[unit.side]['total'] += unit.quantity;
    }
    return total;
  },

  countTroops: function(units, type) {
    var total = 0;
    for (var i in units) {
      var unit = units[i];
      if (type) total += unit[type];
      else total += unit.quantity;
    }
    return total;
  },

  getUnitById: function(id) {
    if (id === undefined) throw new Error('MissingParam', 'Must supply an id.');
    var units = this.getAllUnits();
    for (var i in units) {
      if (units[i].id == id) {
        return units[i];
      }
    }
  },

  getVisibleEnemyUnits: function(side) {
    try {
      if (this.visible_enemy_units[side] !== undefined &&
          this.visible_enemy_units[side].turn == Game.turn) {
        return this.visible_enemy_units[side].units;
      }
    }
    catch (ex) {
      // continue into function and cache results
    }

    if (side === undefined) throw new Error('MissingParam', 'Must supply value for side.');
    var visible = LineOfSight.getEnemyUnitsInSight(side);
    if (this.visible_enemy_units === undefined) this.visible_enemy_units = {};
    this.visible_enemy_units[side] = {
      turn: Game.turn,
      units: visible,
    };
    return visible;
  },


  // Side-scoped stop points are also used for city supply and remain valid
  // after the last friendly unit has disbanded. Preserve the original ordering
  // and sight filter used by every unit's movement planner.
  getStopPointsForSide: function(side, ignore_sight) {
    var stop_points = [];
    var enemy_units = ignore_sight ? this.getEnemyUnits(side) : this.getVisibleEnemyUnits(side);
    for (var i in enemy_units) stop_points.push(enemy_units[i].at());

    var fires = ignore_sight ? Query.getNonDestroyed('Fire') : Query.getNonDestroyedFiresInSight(side);
    for (var i in fires) stop_points.push(fires[i].at());

    var sieges = Entity.get('Siege');
    for (var i in sieges) {
      var siege = sieges[i];
      if (siege.sieging_side == side) continue;
      stop_points.push(siege.at());
      for (var j in siege.affected_tiles) stop_points.push(siege.affected_tiles[j].at());
    }

    Utility.removeDuplicatePoints(stop_points);
    return stop_points;
  },

  // Movement influence only. City supply intentionally keeps its original
  // occupied-cell/fire/siege helper above. Build only from visible units when
  // planning; the authoritative move may encounter an unseen army.
  getMovementStopContext: function(side, start, ignore_sight, visible_enemies) {
    if(!ignore_sight){
      var known=this.knownMovementProjection(side);
      return MovementRoute.influenceContext(known.stops,known.enemies,known.friendly,start,known.size);
    }
    var stops=this.getStopPointsForSide(side,ignore_sight);
    var visible=new Set((visible_enemies||this.getVisibleEnemyUnits(side)).map(e=>e.id));
    var enemies=this.getEnemyUnits(side).map(e=>({at:e.at(),battle:!!e.battle,visible:visible.has(e.id)}));
    return MovementRoute.influenceContext(stops,enemies,this.getFriendlyUnits(side).map(e=>e.at()),start,Game.map_grid);
  },

  getMovementStopPoints: function(context,target){return MovementRoute.stopPoints(context,target);},

  // Only remembered terrain/fires and presently visible living enemies are
  // authorized for preview. Never use the full engine movement graph or the
  // legacy sight helper's fallback-to-all-enemies when sight is absent.
  knownMovementProjection: function(side) {
    var sight=LineOfSight.getPointsInSight(side);
    var visible=p=>!Game.fog_of_war||!!(sight&&sight[p.x]&&sight[p.x][p.y]);
    var enemies=this.getEnemyUnits(side).filter(e=>e.alive&&visible(e.at()))
      .map(e=>({at:e.at(),battle:!!e.battle,visible:true}));
    var stops=enemies.map(e=>e.at);
    for(var fire of Query.getNonDestroyedFiresInSight(side))if(visible(fire.at()))stops.push(fire.at());
    // Siege is disabled in authoritative rooms; retain legacy engine support.
    for(var siege of Entity.get('Siege'))if(siege.sieging_side!==side&&visible(siege.at())){
      stops.push(siege.at());for(var tile of siege.affected_tiles)if(visible(tile.at()))stops.push(tile.at());
    }
    Utility.removeDuplicatePoints(stops);
    return {size:{width:Game.map_grid.width,height:Game.map_grid.height},
      weights:Game.spotted[side].movement,fires:Query.getSpottedFires(side).map(f=>f.at()),
      friendly:this.getFriendlyUnits(side).map(e=>e.at()),enemies:enemies,stops:stops};
  },

  removeUnitFromList: function(unit_id, units) {
    for (var i=units.length - 1; i>=0; i--) {
      if (!units[i] || units[i].getId() == unit_id) {
        units.splice(i, 1);
      }
    }
  },

}

if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
  module.exports = Units;
} else {
  window.Units = Units;
}

