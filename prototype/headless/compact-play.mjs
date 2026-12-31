// A test/benchmark strategy using only active-player knowledge; diagnostics
// count contacts/retreats after decisions, not during them.
export function playCompactTurn(match,side,{mixed=false,edit=false}={}){
  let view=match.observe(side);
  const turn=view.turnCount;
  const choices=['start_fire','pillage','capture','sack'];
  let actions=0,retreatOrders=0;
  const retreating=[];
  if(mixed&&turn%2===0){
    const action=view.actions.find(a=>a.kind==='unitAction'&&choices.includes(a.action));
    if(action){match.perform(side,action);actions++;view=match.observe(side);}
  }
  for(const u of view.own){
    const midX=view.size.width/2,midY=view.size.height/2;
    const candidates=view.actions.filter(a=>a.kind==='move'&&a.unitId===u.id);
    const score=a=>u.battle ?
      (side===0?a.target.x:view.size.width-1-a.target.x)*10+Math.abs(a.target.y-u.at.y) :
      Math.abs(a.target.x-midX)*10+Math.abs(a.target.y-midY);
    candidates.sort((a,b)=>score(a)-score(b)||a.target.x-b.target.x||a.target.y-b.target.y);
    if(!candidates.length)continue;
    if(edit&&!u.battle&&candidates.length>1){
      match.perform(side,candidates[1]);
      match.perform(side,{kind:'clearMove',unitId:u.id});
    }
    match.perform(side,candidates[0]);
    if(u.battle){retreatOrders++;retreating.push({id:u.id,at:u.at});}
  }
  if(mixed&&turn%2===1){
    // Unit actions may invalidate earlier planned movement; final path-list
    // payload must reflect the real chronological choice ordering.
    const refreshed=match.observe(side);
    const action=refreshed.actions.find(a=>a.kind==='unitAction'&&choices.includes(a.action));
    if(action){match.perform(side,action);actions++;}
  }
  match.perform(side,{kind:'endTurn'});
  const reports=match.observe(side).recentBattles;
  const units=match.snapshot().units;
  const retreatMoves=retreating.filter(order=>{
    const unit=units.find(u=>u.id===order.id);
    return unit&&unit.alive&&!unit.battle&&(unit.at.x!==order.at.x||unit.at.y!==order.at.y);
  }).length;
  return {actions,retreatOrders,retreatMoves,reports};
}
