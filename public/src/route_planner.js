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
  // Enumerate only physically reachable endpoints in one turn. A stopped
  // tile remains a legal endpoint but cannot expand (except the starting tile).
  // The direct-attack exception is evaluated per visible target, not by
  // mutating a shared A* graph or consulting unseen enemy positions.
  function oneTurnPaths(graph,start,movement,stops) {
    var blocked=new Set(stops.map(key)),startKey=key(start),paths=new Map(),
      distances=new Map([[startKey,0]]),parents=new Map(),open=[{p:start,cost:0}];
    while(open.length){
      open.sort((a,b)=>b.cost-a.cost);
      var next=open.pop(),p=next.p,k=key(p);
      if(next.cost!==distances.get(k))continue;
      if(k!==startKey){
        var path=[],cursor=p;
        while(key(cursor)!==startKey){path.unshift(cursor);cursor=parents.get(key(cursor));}
        paths.set(k,path);
        if(blocked.has(k))continue;
      }
      for(var neighbour of graph.neighbors(p)){
        if(neighbour.isWall())continue;
        var cost=next.cost+neighbour.getCost(p),n=key(neighbour);
        if(cost>movement||cost>=(distances.get(n)??Infinity))continue;
        distances.set(n,cost);parents.set(n,p);open.push({p:neighbour,cost:cost});
      }
    }
    return paths;
  }
  function reachablePaths(projection,unit,context){
    if(!projection||!unit||unit.movement<=0)return new Map();
    var scratch=context||contextFor(projection,unit),graph=scratch.graph,
      start=graph.grid[unit.at.x][unit.at.y],movement=unit.movement+(unit.battle?1:0);
    if(scratch.reachable)return scratch.reachable;
    var result=oneTurnPaths(graph,start,movement,stopPoints(scratch.influence));
    for(var ring of scratch.influence.rings){
      if(!ring.visible)continue;
      var k=key(ring.at),direct=oneTurnPaths(graph,start,movement,stopPoints(scratch.influence,ring.at)).get(k);
      if(direct)result.set(k,direct);
    }
    scratch.reachable=result;
    return result;
  }
  function reachableThisTurn(projection,unit,context){
    return [...reachablePaths(projection,unit,context).values()].map(path=>point(path.at(-1)));
  }
  function planNodes(projection,unit,target,queue=false,context) {
    if(!inBounds(target,projection.size)||equal(target,unit.at)||unit.movement<=0)return false;
    var prefix=queue?(unit.plannedPath||[]):[];
    if(queue&&!prefix.length)return false;
    if(prefix.some(p=>!inBounds(p,projection.size)))return false;
    var start=prefix.length?prefix[prefix.length-1]:unit.at;
    var scratch=context&&!queue?context:contextFor(projection,unit,start),graph=scratch.graph;
    if(graph.grid[target.x][target.y].isWall())return false;
    var exact=!queue?reachablePaths(projection,unit,scratch).get(key(target)):null;
    var movement=unit.movement===unit.maxMovement?unit.movement:[unit.movement,unit.maxMovement];
    // astar.init resets scores but not node.stopPoint. Reset the previous
    // query's target-specific stop mask before reusing this scratch graph.
    for(var p of scratch.previousStops||[])graph.grid[p.x][p.y].stopPoint=false;
    var stops=stopPoints(scratch.influence,target);scratch.previousStops=stops;
    var nodes=astar.search(graph,graph.grid[start.x][start.y],graph.grid[target.x][target.y],movement,stops);
    if(exact){
      var first=turnPath(nodes,unit.movement+(unit.battle?1:0),target,scratch.influence);
      // Preserve legacy path choice when it really reaches the target this
      // turn. Otherwise choose the independently proven one-turn route.
      if(!first||!equal(first.at(-1),target))nodes=exact;
      return nodes;
    }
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
  function enemyEstimate(view,id){
    // The viewer's terrain knowledge and visible units ONLY. An enemy's
    // actual movement, retreat constraints, hidden allies and plans are not
    // available. Withhold estimates for engaged enemies rather than guess.
    var enemy=view?.enemies.find(e=>e.id===id),known=view?.planning;
    if(!enemy||enemy.battle||!known||!Number.isFinite(enemy.baseMovement)||enemy.baseMovement<=0)return [];
    var opposing=view.own.map(u=>({at:u.at,battle:u.battle,visible:true}));
    var projection={size:known.size,weights:known.weights,fires:known.fires,
      friendly:view.enemies.map(e=>e.at),enemies:opposing,stops:opposing.map(e=>e.at).concat(known.fires)};
    return reachableThisTurn(projection,{id:enemy.id,at:enemy.at,movement:enemy.baseMovement,
      maxMovement:enemy.baseMovement,battle:false,retreatBlocks:[]});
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
  return {influenceContext,stopPoints,partialPath,turnPath,contextFor,reachableThisTurn,planNodes,plannedTurns,enemyEstimate,preview};
})(typeof module==='object'&&module.exports?require('../lib/astar').Graph:Graph,
   typeof module==='object'&&module.exports?require('../lib/astar').astar:astar);
if(typeof module==='object'&&module.exports)module.exports=RoutePlanner;
