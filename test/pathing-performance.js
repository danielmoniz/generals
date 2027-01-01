var assert=require('assert');
var Pathing=require('../public/src/pathing');
var lib=require('../public/lib/astar');
describe('Pathfinding hot-loop regression',function(){
  it('preserves directional barriers in both searches without requiring barriers on other nodes',function(){
    var graph=new lib.Graph([[1],[1],[1]]);
    var barrier=[{start:{x:0,y:0},blocked:{x:1,y:0}}];
    assert.deepEqual(lib.astar.search(graph,graph.grid[0][0],graph.grid[2][0],5,[],barrier),[]);
    assert.deepEqual(lib.astar.findReachablePoints(graph,graph.grid[0][0],5,[],1,barrier),[]);
    assert.deepEqual(lib.astar.search(graph,graph.grid[2][0],graph.grid[0][0],5,[]).map(x=>x.x),[1,0]);
  });
  it('preserves fractional prefix limits and impossible first step with linear cost reads',function(){
    var reads=0,path=Array.from({length:40},(_,x)=>({x:x,y:0,getCost:function(){reads++;return 0.5}}));
    assert.deepEqual(Pathing.getPartialPath(path,10),path.slice(0,20));
    assert(reads<=22,'prefix should not be re-summed for every tile');
    assert.strictEqual(Pathing.getPartialPath(path,0.25),false);
    assert.deepEqual(Pathing.getPartialPath(path,20),path);
  });
});
