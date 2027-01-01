const assert = require('node:assert/strict');
const Units = require('../public/src/units');
const util = require('../public/src/utility');

describe('Historical movement-only enemy influence', function () {
  let prior, enemies, friendly, visible;
  const make = (id,side,x,y,battle=false) => ({id,side,battle,alive:true,at:()=>({x,y})});
  const key = p => p.x+','+p.y;
  const points = xs => xs.map(key).sort();
  const get = (start,target,all=false) =>
    points(Units.getMovementStopPoints(Units.getMovementStopContext(0,start,all,visible),target));
  beforeEach(function () {
    prior = Object.fromEntries(['Entity','Game','LineOfSight','Utility','Query'].map(k=>[k,global[k]]));
    enemies=[make('e',1,3,3)];
    friendly=[make('a',0,0,3)];
    visible=enemies.slice();
    global.Game={turn:0,fog_of_war:true,map_grid:{width:6,height:6},spotted:[{movement:[]}]};
    global.Entity={get:type=>type==='Unit'?[...friendly,...enemies]:[]};
    global.LineOfSight={getEnemyUnitsInSight:()=>visible,getPointsInSight:()=>{let points=[];for(let u of visible){let {x,y}=u.at();(points[x]||=[])[y]=true}return points}};
    global.Utility=util;
    global.Query={getNonDestroyed:()=>[],getNonDestroyedFiresInSight:()=>[],getSpottedFires:()=>[]};
    Units.flushCaches();
  });
  afterEach(function () {Object.assign(global,prior);Units.flushCaches();});
  it('restores the cardinal four-cell perimeter, never diagonal cells',function(){
    assert.deepEqual(get({x:0,y:3},{x:5,y:3}),['2,3','3,2','3,3','3,4','4,3']);
    // City supply and the late-master occupied-cell rule deliberately unchanged.
    assert.deepEqual(points(Units.getStopPointsForSide(0,false)),['3,3']);
  });
  it('direct attack, engaged enemy, starting adjacent and friendly occupation each exempt only the relevant ring',function(){
    assert.deepEqual(get({x:0,y:3},{x:3,y:3}),['3,3']);
    assert.deepEqual(get({x:2,y:3},{x:5,y:3}),['3,3']);
    enemies[0].battle=true;
    assert.deepEqual(get({x:0,y:3},{x:5,y:3}),['3,3']);
    enemies[0].battle=false;
    friendly.push(make('b',0,2,3));
    assert.deepEqual(get({x:0,y:3},{x:5,y:3}),['3,2','3,3','3,4','4,3']);
    enemies.push(make('f',1,3,5));visible=enemies.slice();Units.flushCaches();
    assert.deepEqual(get({x:0,y:3},{x:3,y:3}),['2,5','3,3','3,4','3,5','4,5']);
  });
  it('reuses only the current start and sight context; direct attacks cannot poison ordinary target masks',function(){
    const context=Units.getMovementStopContext(0,{x:0,y:3},false);
    const ordinary=Units.getMovementStopPoints(context,{x:5,y:3});
    assert.deepEqual(points(ordinary),['2,3','3,2','3,3','3,4','4,3']);
    assert.deepEqual(points(Units.getMovementStopPoints(context,{x:3,y:3})),['3,3']);
    assert.strictEqual(Units.getMovementStopPoints(context,{x:5,y:4}),ordinary);
    assert.deepEqual(points(ordinary),['2,3','3,2','3,3','3,4','4,3']);
  });
  it('an unseen target has no preview influence but retains execution influence; edge rings stay in bounds',function(){
    enemies=[make('e',1,0,0)];visible=[];Units.flushCaches();
    assert.deepEqual(get({x:3,y:0},{x:0,y:0}),[]);
    assert.deepEqual(get({x:3,y:0},{x:0,y:0},true),['0,0','0,1','1,0']);
  });
});
