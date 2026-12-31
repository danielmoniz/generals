"""Runs the real local app in two independent Chromium processes.

Install Playwright (Python) and Chromium once; set CHROMIUM_PATH if needed.
No test-only gameplay routes or state mutations: test RNG is scoped to server
map/seed generation; client decisions use the existing UI/action functions.
"""
from playwright.sync_api import sync_playwright
from pathlib import Path
import argparse, json, os, subprocess, time, urllib.request

ROOT = Path(__file__).resolve().parents[1]
PROBE = r'''(() => {
 const trace = [], draws = [], events = [];
 const original = Random.random;
 const gameNextTurn = Game.nextTurn;
 const trigger = Crafty.trigger;
 const snapshot = () => ({
   turn: Game.turn_count, side: Game.turn,
   rng: {seed: Random.seed, count: Random.called},
   weather: {rain: Game.weather.rain, wind: Game.weather.wind_dir.slice()},
   winner: Game.player_winner ?? null,
   will: Victory.will_to_fight.slice(),
   units: Crafty('Unit').get().map(u => ({
     id:u.id, side:u.side, type:u.type, at:u.at(), quantity:u.quantity, injured:u.injured,
     supply:u.supply_remaining, maxSupply:u.max_supply, dissent:u.dissent,
     movement:u.movement, alive:u.alive, battle:!!u.battle,
     battleSide:u.battle_side??null, path:u.move_target_path_list??[],
     lastMoves:u.last_moves??[], actions:u.performed_actions??[],
   })).sort((a,b)=>String(a.id).localeCompare(String(b.id))),
   terrain: Game.terrain.map(row=>row.map(t=>({
     type:t.type, owner:t.owner??null, fire:!!t.on_fire, burned:!!t.burned, pillaged:!!t.pillaged,
     supply:t.remaining_tile_supply??null, flammable:!!t.flammable,
     sacked:!!t.sacked, ruined:!!t.ruined, side:t.side??null,
     providedSupply:t.remaining_provided_supply??null
   }))),
   battles: Crafty('Battle').get().map(b=>({
     at:b.at(), turns:b.num_turns, attackingSide:b.attacking_side,
     defenders:(b.defenders||[]).map(u=>u.id).sort(),
     attackers:(b.attackers||[]).map(u=>u.id).sort()
   })).sort((a,b)=>a.at.x-b.at.x||a.at.y-b.at.y),
   fires: Crafty('Fire').get().filter(f=>!f.destroyed).map(f=>({
     at:f.at(), days:f.days_left, started:f.turn_started, spread:f.will_spread??null
   })).sort((a,b)=>a.at.x-b.at.x||a.at.y-b.at.y)
 });
 Random.random = function() {
   const value = original.apply(this,arguments);
   const stack = new Error().stack.split('\n').slice(2,4).map(l=>l.trim().split(' (')[0]);
   draws.push({turn:Game.turn_count, seed:Random.seed, count:Random.called, source:stack, value});
   return value;
 };
 Crafty.trigger = function(event) {
   if (['SpreadFire','NextTurn','RetreatUnits','StartSiegeBattles','StartBattles','ResolveSieges','ResolveBattles','EndBattles'].includes(event)) {
     events.push({turn:Game.turn_count,event});
   }
   return trigger.apply(this, arguments);
 };
 Game.nextTurn = function() {
   const result = gameNextTurn.apply(this,arguments);
   trace.push({state:JSON.parse(JSON.stringify(snapshot())), rng:draws.splice(0), events:events.splice(0)});
   return result;
 };
 window.__syncProbe = {snapshot,trace};
 return snapshot();
})()'''
def wait_http(url):
    for _ in range(50):
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                if r.status == 200: return
        except OSError: time.sleep(.2)
    raise RuntimeError("Server didn't start")
def same(label, a,b):
    if isinstance(a,dict) and isinstance(b,dict):
        if a.keys()!=b.keys(): raise AssertionError(f"{label}: different keys {a.keys() ^ b.keys()}")
        for key in a: same(f'{label}.{key}',a[key],b[key])
        return
    if isinstance(a,list) and isinstance(b,list):
        if len(a)!=len(b): raise AssertionError(f"{label}: checkpoint counts {len(a)} != {len(b)}")
        for i,(x,y) in enumerate(zip(a,b)):
            same(f"{label}, checkpoint {i}", x,y)
        return
    if a != b:
        raise AssertionError(f'{label}: first differing value {a!r} != {b!r}')
def run_case(playwright, port, seed, fire_enabled, turns, output, movement=False, stress=False, delay_ms=0):
    mode = 'fire' if fire_enabled else 'no-fire'
    if movement or stress: mode += '-movement'
    if stress: mode += '-stress'
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':str(seed),'GENERALS_TEST_RELAY_DELAY_MS':str(delay_ms)}
    logfile=output/f'{mode}-server.log'
    with logfile.open('w') as log:
        server=subprocess.Popen(['node','tools/seeded-browser-server.js'],cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT)
        browsers=[]; pages=[]; errs=[]; histories=[]
        try:
            url=f'http://127.0.0.1:{port}/'; wait_http(url)
            opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
            if os.getenv('CHROMIUM_PATH'): opts['executable_path']=os.environ['CHROMIUM_PATH']
            for i in range(2):
                browser=playwright.chromium.launch(**opts); browsers.append(browser)
                page=browser.new_page(); pages.append(page)
                if stress:
                    # Fixed offsets, not frozen time: both clients' clocks still advance.
                    offset = (-1 if i==0 else 1)*300000
                    page.add_init_script(f"const localNow=Date.now.bind(Date); Date.now=()=>localNow()+({offset});")
                page.on('pageerror',lambda error,i=i: errs.append({'player':i,'error':str(error)}))
                page.on('dialog',lambda dialog: dialog.accept())
                page.goto(url)
                page.wait_for_function("socket.connected && $('#online-users li').length > 0")
                assert page.locator('#start-hotseat-button').is_visible()
                assert not page.locator('#options').is_visible()
                page.locator('#username').fill('SyncProbe'+str(i)); page.locator('form.change-name button').click()
                page.wait_for_function(f"my_username==='SyncProbe{i}'")
            pages[0].wait_for_function("$('#online-users li').length===2")
            pages[0].locator('li.user[username=SyncProbe1]').click()
            pages[0].wait_for_function("window.game_type==='online' && $('#options').is(':visible')")
            pages[1].wait_for_function("window.game_type==='online' && $('#options-waiting').is(':visible')")
            pages[0].click('input[name=map_size][value=tiny]')
            pages[0].locator('input[name=fire]').set_checked(fire_enabled)
            pages[0].click('#start-game')
            for page in pages: page.wait_for_function("Game.played_already",timeout=20000)
            start=[page.evaluate(PROBE) for page in pages]; same('initial state',*start)
            actions=[]; contacts=[]; battle_events=[]; resolved_hidden_contacts=[]
            pages[0].locator('#next-turn').click()
            pages[0].wait_for_function("Game.turn_count===0")
            for turn in range(turns):
                side=turn%2
                active=pages[side]; other=pages[1-side]
                active.wait_for_function(f"Game.turn_count==={turn}")
                if not stress and fire_enabled and turn in (0,1):
                    # Test only an exposed legal action using the currently active player's units.
                    action=active.evaluate("""() => {
                      let u = Units.getFriendlyUnits(Game.player).find(u=>u.getActionChoices().includes('start_fire'));
                      if (!u) return null;
                      Action.perform('unit_action',u,'start_fire');
                      return {turn:Game.turn_count,id:u.id,at:u.at(),action:'start_fire'};
                    }""")
                    if action is None: raise AssertionError(f'No legal fire action for player {side}; seed {seed}')
                    actions.append(action)
                if stress:
                    # Decide from only the active player's visible game state. This
                    # test agent never reads the opponent's hidden positions.
                    decision=active.evaluate(r'''() => {
                      const ret=[];
                      const side=Game.player;
                      const units=Units.getFriendlyUnits(side).filter(u=>u.alive);
                      const actionFirst=Math.floor(Game.turn_count/2)%2===0;
                      const ranked=['capture','sack','pillage','start_fire'];
                      function localAction(u) {
                        const choices=u.getActionChoices();
                        const kind=ranked.find(k=>choices.includes(k));
                        if (kind) {
                          Action.perform('unit_action',u,kind);
                          ret.push({id:u.id,at:u.at(),action:kind});
                        }
                      }
                      function move(u) {
                        u.updatePossibleMoves();
                        const at=u.at();
                        const targets=LineOfSight.getEnemyUnitsInSight(side).map(e=>e.at());
                        // Vary exploration by turn and unit, pursue visible enemies
                        // when present, otherwise advance into the unexplored map.
                        const edge=side===0?Game.map_grid.width-1:0;
                        const index=units.indexOf(u);
                        const lane=(index*3+Math.floor(Game.turn_count/2))%Game.map_grid.height;
                        const scoring=p=> targets.length ?
                          Math.min(...targets.map(t=>Math.abs(t.x-p.x)+Math.abs(t.y-p.y))) :
                          Math.abs(edge-p.x)+Math.abs(lane-p.y);
                        const candidates=u.possible_moves.map(p=>p.at())
                          .filter(p=>p.x!==at.x || p.y!==at.y);
                        candidates.sort((a,b)=>scoring(a)-scoring(b)||a.x-b.x||a.y-b.y);
                        const target=candidates[0];
                        if (!target) return;
                        u.prepareMove(target.x,target.y);
                        if (u.move_target_path_list?.length)
                          ret.push({id:u.id,from:at,to:target,path:u.move_target_path_list.slice()});
                      }
                      for (const u of units) {
                        if (actionFirst) { localAction(u); move(u); }
                        else { move(u); localAction(u); }
                      }
                      return {order:actionFirst?'action-first':'move-first', steps:ret};
                    }''')
                    actions.append({'turn':turn,**decision})
                    # Observer only, after decisions are final: detect a chosen
                    # route crossing an enemy who was hidden from that player.
                    contact=active.evaluate(r'''() => {
                      const side=Game.player;
                      const visible=new Set(LineOfSight.getEnemyUnitsInSight(side).map(e=>e.id));
                      const hidden=Units.getEnemyUnits(side).filter(e=>!visible.has(e.id));
                      const result=[];
                      for (const u of Units.getFriendlyUnits(side)) {
                        const path=u.move_target_path||[];
                        for (const e of hidden) {
                          if (path.some(n=>n.x===e.at().x&&n.y===e.at().y))
                            result.push({unit:u.id,enemy:e.id,at:e.at()});
                        }
                      }
                      return result;
                    }''')
                    contacts.extend({'turn':turn,**c} for c in contact)
                elif movement:
                    # Move using only this player's exposed movement choices. Preference
                    # is generic progress toward the middle; it never sees hidden units.
                    moves=active.evaluate("""() => {
                      const ret=[];
                      for (const u of Units.getFriendlyUnits(Game.player)) {
                        if (!u.alive) continue;
                        u.updatePossibleMoves();
                        const at=u.at();
                        const candidates=u.possible_moves.map(p=>p.at()).filter(p=>p.x!==at.x||p.y!==at.y);
                        candidates.sort((a,b)=>Math.abs(a.x-Game.map_grid.width/2)-Math.abs(b.x-Game.map_grid.width/2)
                          || Math.abs(a.y-Game.map_grid.height/2)-Math.abs(b.y-Game.map_grid.height/2)
                          || a.x-b.x || a.y-b.y);
                        const target=candidates[0];
                        if (!target) continue;
                        const result=u.prepareMove(target.x,target.y);
                        if (u.move_target_path_list?.length) ret.push({id:u.id,from:at,to:target,pathLength:u.move_target_path_list.length});
                      }
                      return ret;
                    }""")
                    actions.append({'turn':turn,'moves':moves})
                active.locator('#next-turn').click()
                for page in pages:
                    page.wait_for_function(f"Game.turn_count==={turn+1} || Game.player_winner!==undefined",timeout=12000)
                if errs: raise RuntimeError(f'Page errors {errs}')
                histories=[page.evaluate("window.__syncProbe.trace") for page in pages]
                same(f'after turn {turn}', histories[0], histories[1])
                if stress:
                    state=histories[0][-1]['state']
                    for checkpoint in histories[0][-2:]:
                        seen=checkpoint['state']['units']
                        for contact in contacts:
                            if contact['turn']!=turn: continue
                            involved=[u for u in seen if u['id'] in (contact['unit'],contact['enemy'])]
                            if len(involved)==2 and all(u['at']==contact['at'] and u['battle'] for u in involved):
                                resolved_hidden_contacts.append({**contact,'checkpoint':checkpoint['state']['turn']})
                    battle_events.extend({'turn':turn,'unit':u['id'],'at':u['at']} for u in state['units'] if u['battle'])
                if any(page.evaluate("Game.player_winner!==undefined") for page in pages): break
            assert not errs, errs
            if not stress:
                assert not fire_enabled or sum(a.get('action')=='start_fire' for a in actions)==2, actions
            fire_actions=sum(a.get('action')=='start_fire' for a in actions) + sum(step.get('action')=='start_fire' for a in actions for step in a.get('steps',[]))
            fuel=[sum(bool(t['fire'] or t['burned']) for row in trace['state']['terrain'] for t in row) for trace in histories[0]]
            if stress:
                assert bool(fire_actions) == bool(max(fuel)), (fire_actions,fuel)
                if not fire_enabled: assert not fire_actions
            else: assert fire_enabled == bool(max(fuel)), fuel
            end=[page.evaluate("Game.player_winner??null") for page in pages]
            if (movement or stress) and end[0] is None:
                # Exercise the real end flow if the turn cap was reached before victory.
                pages[1].locator('#surrender').click()
                for page in pages: page.wait_for_function("Game.player_winner!==undefined")
                end=[page.evaluate("Game.player_winner??null") for page in pages]
                assert end==[0,0], end
                end_reason='surrender at bounded test cap'
            else: end_reason='natural victory' if end[0] is not None else 'turn cap'
            result={'end':end,'endReason':end_reason,'seed':seed,'mode':mode,'turns':turns,'actions':actions,'initial':start[0],'trace':histories[0],'fuelTiles':fuel,'hiddenPathContacts':contacts,'resolvedHiddenContacts':resolved_hidden_contacts,'battleObservations':battle_events,'fireActions':fire_actions,'relayDelayMs':delay_ms}
            (output/f'{mode}.json').write_text(json.dumps(result,indent=2))
            print(f'{mode}: {len(histories[0])} matching half-turn checkpoints, {histories[0][-1]["state"]["rng"]["count"]} RNG draws; ignitions={fire_actions}, affected tiles={max(fuel)}, ending={end_reason}, hidden path contacts={len(contacts)}, battle observations={len(battle_events)}',flush=True)
        except Exception as exc:
            latest=[]
            for i,page in enumerate(pages):
                try:
                    latest.append(page.evaluate("window.__syncProbe?.trace || []"))
                except Exception:
                    latest.append(histories[i] if i<len(histories) else [])
            (output/f'{mode}-failure.json').write_text(json.dumps({'error':str(exc),'errors':errs,'checkpoints':latest},indent=2))
            raise
        finally:
            for browser in browsers: browser.close()
            server.terminate(); server.wait(timeout=8)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--seed',type=int,default=42)
    parser.add_argument('--turns',type=int,default=10)
    parser.add_argument('--output',type=Path,default=Path('/tmp/generals-sync-probe'))
    parser.add_argument('--mode',choices=['both','fire','no-fire'],default='both')
    parser.add_argument('--movement',action='store_true')
    parser.add_argument('--stress',action='store_true',help='Use sight-limited exploring movement and interleaved local actions, with five-minute clock offsets')
    parser.add_argument('--relay-delay-ms',type=int,default=0,help='Delay test-only relay, never change production server')
    parser.add_argument('--port',type=int,default=5079)
    args=parser.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        for fire in [False,True]:
            if args.mode=='fire' and not fire or args.mode=='no-fire' and fire: continue
            run_case(p,args.port,args.seed,fire,args.turns,args.output,args.movement,args.stress,args.relay_delay_ms)
