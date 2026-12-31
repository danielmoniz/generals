// A reproducible baseline strategy. Decisions consume only current player observations.
export function playTurn(match,side,ignite=false) {
  if (ignite) {
    const a=match.observe(side).actions.find(a=>a.kind==='unitAction'&&a.action==='start_fire');
    if (a) match.perform(side,a);
  }
  for (const u of match.observe(side).own) {
    const o=match.observe(side),midX=o.size.width/2,midY=o.size.height/2;
    const choices=o.actions.filter(a=>a.kind==='move'&&a.unitId===u.id);
    // Generic centreward movement; no use of hidden data or enemy coordinates.
    choices.sort((a,b)=>Math.abs(a.target.x-midX)-Math.abs(b.target.x-midX)
      || Math.abs(a.target.y-midY)-Math.abs(b.target.y-midY)
      || a.target.x-b.target.x || a.target.y-b.target.y);
    if(choices.length)match.perform(side,choices[0]);
  }
  match.perform(side,{kind:'endTurn'});
}
