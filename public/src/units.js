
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
    var stops = this.getStopPointsForSide(side, ignore_sight);
    var enemies = ignore_sight ? this.getEnemyUnits(side) : this.getVisibleEnemyUnits(side);
    var visible = new Set((visible_enemies || this.getVisibleEnemyUnits(side)).map(e => e.id));
    var friendly = new Set(this.getFriendlyUnits(side).map(e => {
      var point = e.at(); return point.x + ',' + point.y;
    }));
    var rings = [];
    for (var enemy of enemies) {
      var at = enemy.at();
      if (enemy.battle || Utility.getDistance(start, at) <= 1) continue;
      var points = Utility.getAdjacentPoints(at, Game.map_grid)
        .filter(p => !friendly.has(p.x + ',' + p.y));
      rings.push({at:at, visible:visible.has(enemy.id), points:points});
    }
    return {stops:stops, rings:rings};
  },

  getMovementStopPoints: function(context, target) {
    // Legal enumeration searches many target tiles against one immutable
    // context. Only directly targeting a known ring's army changes the mask.
    var direct = target && context.rings.some(ring =>
      ring.visible && target.x === ring.at.x && target.y === ring.at.y);
    if (!direct && context.defaultPoints) return context.defaultPoints;
    var result = context.stops.slice();
    var seen = new Set(result.map(p => p.x + ',' + p.y));
    for (var ring of context.rings) {
      if (direct && ring.visible && target.x === ring.at.x && target.y === ring.at.y) continue;
      for (var p of ring.points) {
        var key = p.x + ',' + p.y;
        if (!seen.has(key)) { seen.add(key); result.push(p); }
      }
    }
    if (!direct) context.defaultPoints = result;
    return result;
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

