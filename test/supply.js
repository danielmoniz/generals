var assert = require('assert');
var Supply = require('../public/src/supply');
var UnitQueries = require('../public/src/units');
var UtilityModule = require('../public/src/utility');
var pathfinder = require('../public/lib/astar');

describe('City supply after a force disbands', function() {
  var prior;
  beforeEach(function() {
    prior = {Units:global.Units,Game:global.Game,Entity:global.Entity,Query:global.Query,
      Utility:global.Utility,LineOfSight:global.LineOfSight,Graph:global.Graph};
  });
  afterEach(function() {
    Object.keys(prior).forEach(function(k) {
      if (prior[k] === undefined) delete global[k];
      else global[k]=prior[k];
    });
    UnitQueries.flushCaches();
  });

  it('does not replenish a unit after its own eating step disbands it', function() {
    var fed=[],stored=[];
    function unit(id,starves) {
      return {alive:true,rank:id,getSuppliedTurns:function(){return 0;},
        eat:function(){fed.push(id);if(starves)this.alive=false;},
        storeSupply:function(){stored.push(id);}};
    }
    global.Units={getFriendlyUnits:function(){return [unit(1,true),unit(2,false)];}};
    Supply.cityBasedUnitSupply(0);
    assert.deepStrictEqual(fed,[1,2]);
    assert.deepStrictEqual(stored,[2]);
  });

  it('can calculate a city supply range without any friendly units (including overlay callers)', function() {
    var city={at:function(){return {x:1,y:1};},supply_range:2};
    global.Units=UnitQueries;
    global.Utility=UtilityModule;
    global.Graph=pathfinder.Graph;
    global.Game={turn:0,terrain_difficulty_with_roads:[[1,1,1],[1,1,1],[1,1,1]],
      pathfind:pathfinder.astar,map_grid:{width:3,height:3}};
    global.Entity={get:function(){return [];}};
    global.LineOfSight={getEnemyUnitsInSight:function(){return [];}};
    global.Query={getOwnedSettlements:function(side,cities){return cities||[city];},
      getNonDestroyed:function(){return [];},getNonDestroyedFiresInSight:function(){return [];}};
    UnitQueries.flushCaches();
    var points=Supply.getCitySupplyArea(0,false,[city]);
    assert.ok(points[1][1]);
    assert.ok(points[0][1]);
    assert.ok(city.supplied_points);
  });

  it('calculates identical sight-filtered stop points even with no friendly units', function() {
    function at(x,y) {return {at:function(){return {x:x,y:y};}};}
    var e1=Object.assign(at(2,3),{side:1}),e2=Object.assign(at(4,5),{side:1});
    var fire=at(6,7),duplicate=at(2,3),otherFire=at(8,9);
    var siege=Object.assign(at(10,11),{sieging_side:1,affected_tiles:[at(10,12)]});
    global.Entity={get:function(kind){return kind==='Unit'?[e1,e2]:kind==='Siege'?[siege]:[];}};
    global.Game={turn:0};
    global.LineOfSight={getEnemyUnitsInSight:function(){return [e1];}};
    global.Query={getNonDestroyed:function(){return [fire,duplicate,otherFire];},
      getNonDestroyedFiresInSight:function(){return [fire,duplicate];}};
    global.Utility=UtilityModule;
    UnitQueries.flushCaches();
    assert.equal(UnitQueries.getFriendlyUnits(0).length,0);
    assert.deepStrictEqual(UnitQueries.getStopPointsForSide(0,false),
      [{x:2,y:3},{x:6,y:7},{x:10,y:11},{x:10,y:12}]);
    assert.deepStrictEqual(UnitQueries.getStopPointsForSide(0,true),
      [{x:2,y:3},{x:4,y:5},{x:6,y:7},{x:8,y:9},{x:10,y:11},{x:10,y:12}]);
  });
});
