/* Pure known-state route planner. No game globals, RNG or opponent state.
 * Both the authoritative order handler and optimistic renderer consume this
 * exact source, plus the original A* implementation. Graph state is scratch.
 */
var RoutePlanner = (function(Graph,astar) {
  function point(p){return {x:p.x,y:p.y}}
  function key(p){return p.x+','+p.y}
  function equal(a,b){return !!a&&!!b&&a.x===b.x&&a.y===b.y}
  function adjacent(a,b){return Math.abs(a.x-b.x)+Math.abs(a.y-b.y)<=1}
  function inBounds(p,size){return !!p&&Number.isInteger(p.x)&&Number.isInteger(p.y)&&p.x>=0&&p.y>=0&&p.x<size.width&&p.y<size.height}
  function influenceContext(base,enemies,friendly,start,size){
    var occupied=new Set(friendly.map(key)),rings=[];
    for(var enemy of enemies){
      var at=enemy.at;
      if(enemy.battle||adjacent(start,at))continue;
      var points=[{x:at.x-1,y:at.y},{x:at.x+1,y:at.y},{x:at.x,y:at.y-1},{x:at.x,y:at.y+1}]
        .filter(p=>inBounds(p,size)&&!occupied.has(key(p)));
      rings.push({at:at,visible:enemy.visible,points:points});
    }
    return {stops:base,rings:rings};
  }
  function stopPoints(context,target){
    var direct=target&&context.rings.some(r=>r.visible&&equal(target,r.at));
    if(!direct&&context.defaultPoints)return context.defaultPoints;
    var result=context.stops.slice(),seen=new Set(result.map(key));
    for(var ring of context.rings){
      if(direct&&ring.visible&&equal(target,ring.at))continue;
      for(var p of ring.points){var k=key(p);if(!seen.has(k)){seen.add(k);result.push(p)}}
    }
    if(!direct)context.defaultPoints=result;
    return result;
  }
  function partialPath(path,movement,stops=[]){
    if(!path.length)return [];
    var stopKeys=new Set(stops.map(key)),cost=0,end=0;
    for(var i=0;i<path.length;i++){
      cost+=path[i].getCost();
      if(cost>movement)break;
      end=i+1;
      if(stopKeys.has(key(path[i])))break;
    }
    return end?path.slice(0,end):false;
  }
  function turnPath(path,movement,target,context) {
    var partial=partialPath(path,movement);
    if(!partial||!partial.length)return false;
    // The legacy move loop unions masks for the full target and the reachable
    // endpoint. If those differ, no army can be exempted in both masks.
    return partialPath(path,movement,stopPoints(context,equal(partial[partial.length-1],target)?target:false));
  }
  function contextFor(projection,unit,start=unit.at) {
    var graph=new Graph(projection.weights);
    for(var p of projection.fires)graph.grid[p.x][p.y].weight=0;
    for(var p of unit.retreatBlocks||[])graph.grid[p.x][p.y].weight=0;
    return {graph:graph,influence:influenceContext(projection.stops,projection.enemies,projection.friendly,start,projection.size)};
  }
  function planNodes(projection,unit,target,queue=false,context) {
    if(!inBounds(target,projection.size)||equal(target,unit.at)||unit.movement<=0)return false;
    var prefix=queue?(unit.plannedPath||[]):[];
    if(queue&&!prefix.length)return false;
    if(prefix.some(p=>!inBounds(p,projection.size)))return false;
    var start=prefix.length?prefix[prefix.length-1]:unit.at;
    var scratch=context&&!queue?context:contextFor(projection,unit,start),graph=scratch.graph;
    if(graph.grid[target.x][target.y].isWall())return false;
    var movement=unit.movement===unit.maxMovement?unit.movement:[unit.movement,unit.maxMovement];
    var nodes=astar.search(graph,graph.grid[start.x][start.y],graph.grid[target.x][target.y],movement,stopPoints(scratch.influence,target));
    if(!nodes.length||!partialPath(nodes,unit.movement))return false;
    return prefix.map(p=>graph.grid[p.x][p.y]).concat(nodes);
  }
  function plannedTurns(projection,unit,path) {
    if(!path?.length)return [];
    var graph=new Graph(projection.weights),target=path[path.length-1],start=unit.at,
      movement=unit.movement+(unit.battle?1:0),turn=1,result=[];
    var fires=new Set(projection.fires.map(key)),nodes=[];
    // The previous queued path may now cross blocked remembered terrain.
    for(var p of path){
      if(!inBounds(p,projection.size)||graph.grid[p.x][p.y].isWall()||fires.has(key(p)))break;
      nodes.push(graph.grid[p.x][p.y]);
    }
    while(nodes.length){
      var context=influenceContext(projection.stops,projection.enemies,projection.friendly,start,projection.size);
      var partial=turnPath(nodes,movement,target,context);
      if(partial){
        for(var p of partial)result.push({x:p.x,y:p.y,turn:turn});
        start=partial[partial.length-1];nodes=nodes.slice(partial.length);
      }else if(movement===unit.maxMovement)break;
      movement=unit.maxMovement;turn++;
      if(movement<=0)break;
    }
    return result;
  }
  function preview(projection,unit,command){
    if(!projection||!unit||!command||unit.id!==command.unitId)return null;
    if(command.kind==='clearMove')return {plannedPath:[],plannedTurns:[],plannedThisTurn:[],plannedTarget:null};
    if(!['move','planMove','queueMove'].includes(command.kind))return null;
    var nodes=planNodes(projection,unit,command.target,command.kind==='queueMove');
    if(!nodes)return null;
    var path=nodes.map(point),turns=plannedTurns(projection,unit,path);
    return {plannedPath:path,plannedTurns:turns,plannedTarget:path.at(-1),
      plannedThisTurn:turns.filter(p=>p.turn===1).map(point)};
  }
  return {influenceContext,stopPoints,partialPath,turnPath,contextFor,planNodes,plannedTurns,preview};
})(typeof module==='object'&&module.exports?require('../lib/astar').Graph:Graph,
   typeof module==='object'&&module.exports?require('../lib/astar').astar:astar);
if(typeof module==='object'&&module.exports)module.exports=RoutePlanner;
