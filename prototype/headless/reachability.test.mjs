import test from 'node:test';
import assert from 'node:assert/strict';
import RoutePlanner from '../../public/src/route_planner.js';
import {createMatch} from './generated.mjs';
const point=(x,y)=>({x,y});
const size={width:7,height:5};
const make=()=>({size,weights:Array.from({length:7},()=>Array(5).fill(1)),fires:[point(1,1)],friendly:[point(0,2)],enemies:[{at:point(4,2),battle:false,visible:true}],stops:[point(4,2)]});
const unit={id:'u',at:point(0,2),movement:5,maxMovement:5,battle:false,retreatBlocks:[],plannedPath:[]};
const command=(u,target)=>({kind:'planMove',unitId:u.id,target});
const reaches=(p,u,t)=>RoutePlanner.preview(p,u,command(u,t))?.plannedThisTurn.some(q=>q.x===t.x&&q.y===t.y)??false;
const keys=points=>new Set(points.map(q=>q.x+','+q.y));

test('legal outline and planned first-turn destinations agree over entire known map, including target exceptions',()=>{
 const p=make();p.weights[1][2]=2;p.weights[0][1]=0;p.weights[0][3]=.5;
 const legal=keys(RoutePlanner.reachableThisTurn(p,unit));
 for(let x=0;x<size.width;x++) for(let y=0;y<size.height;y++){
  if(x===unit.at.x&&y===unit.at.y)continue;
  assert.equal(reaches(p,unit,point(x,y)),legal.has(x+','+y),`${x},${y}`);
 }
 assert(legal.has('4,2'),'direct target exempt from own outer ring');
 assert(!legal.has('5,2'),'cannot move through enemy to far side');
 assert(legal.has('3,2'),'influence is an endpoint');
 assert(!legal.has('1,1'),'known fire blocked');assert(!legal.has('0,1'),'impassable terrain');
});
test('retreat bonus and retreat blockers agree with path preview; engaged enemy has no outer influence',()=>{
 const p=make();p.enemies[0].battle=true;
 const retreat={...unit,movement:2,battle:true,retreatBlocks:[point(1,2)]};
 const legal=keys(RoutePlanner.reachableThisTurn(p,retreat));
 assert(!legal.has('1,2'));assert(legal.has('0,4'));assert(legal.has('1,4'));
 for(let x=0;x<size.width;x++)for(let y=0;y<size.height;y++){
  if(x===retreat.at.x&&y===retreat.at.y)continue;
  assert.equal(reaches(p,retreat,point(x,y)),legal.has(x+','+y),`${x},${y}`);
 }
});
test('both live player projections expose exactly the same legal moves as known-state first-turn preview',()=>{
 for(const fog of [true,false]){
   const m=createMatch(42,{map_size:'medium',fog_of_war:fog,fire:true},{recordTrace:false,compactTurns:true});
   for(const side of [0,1]){
    const v=m.observe(side),u=v.own[0],p=v.planning;
    const actions=keys(v.actions.filter(a=>a.kind==='move'&&a.unitId===u.id).map(a=>a.target));
    assert.deepEqual(actions,keys(RoutePlanner.reachableThisTurn(p,u)));
    for(const target of RoutePlanner.reachableThisTurn(p,u))assert(reaches(p,u,target),JSON.stringify(target));
    // Near each unit, every map tile is checked, irrespective of existing action list.
    for(let dx=-3;dx<=3;dx++)for(let dy=-3;dy<=3;dy++){
     const x=u.at.x+dx,y=u.at.y+dy;if(!v.terrain[x]?.[y]||(!dx&&!dy))continue;
     assert.equal(reaches(p,u,point(x,y)),actions.has(x+','+y));
    }
    m.perform(side,{kind:'endTurn'});
   }
 }
});
test('enemy estimate is opt-in, uses public type and viewer-known state, and withholds battle estimate',()=>{
 const p=make(),enemy={id:'e',at:point(4,2),type:'Infantry',battle:false};
 const view={planning:p,own:[unit],enemies:[enemy]};
 const first=RoutePlanner.enemyEstimate(view,'e',5);assert(first.length>0);
 assert.deepEqual(first,RoutePlanner.enemyEstimate({...view,enemies:[{...enemy,movement:0,plannedPath:[point(3,2)],supply:0}]},'e',5));
 assert.deepEqual(RoutePlanner.enemyEstimate({...view,enemies:[]},'e',5),[]);
 assert.deepEqual(RoutePlanner.enemyEstimate({...view,enemies:[{...enemy,battle:true}]},'e',5),[]);
 assert.deepEqual(RoutePlanner.enemyEstimate({...view,planning:null},'e',5),[]);
});
test('original retreat bonus is exactly one extra movement, but zero movement remains prohibited',()=>{
 const p={size:{width:3,height:1},weights:[[1],[3],[1]],fires:[],friendly:[point(0,0)],enemies:[],stops:[]};
 const base={id:'r',at:point(0,0),movement:2,maxMovement:4,battle:true,retreatBlocks:[],plannedPath:[]};
 assert.deepEqual(RoutePlanner.reachableThisTurn(p,base),[point(1,0)]);
 assert.equal(RoutePlanner.preview(p,base,command(base,point(1,0))).plannedThisTurn.length,1);
 assert.deepEqual(RoutePlanner.reachableThisTurn(p,{...base,battle:false}),[]);
 const exhausted={...base,movement:0};assert.deepEqual(RoutePlanner.reachableThisTurn(p,exhausted),[]);assert.equal(RoutePlanner.preview(p,exhausted,command(exhausted,point(1,0))),null);
});
