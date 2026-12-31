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
     supply:u.supply, dissent:u.dissent, movement:u.movement, alive:u.alive, battle:!!u.battle,
   })).sort((a,b)=>String(a.id).localeCompare(String(b.id))),
   terrain: Game.terrain.map(row=>row.map(t=>({
     type:t.type, owner:t.owner??null, fire:!!t.on_fire, burned:!!t.burned, pillaged:!!t.pillaged,
     supply:t.remaining_tile_supply??null, flammable:!!t.flammable
   }))),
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
   trace.push({state:snapshot(), rng:draws.splice(0), events:events.splice(0)});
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
    if isinstance(a,list) and isinstance(b,list):
        if len(a)!=len(b): raise AssertionError(f"{label}: checkpoint counts {len(a)} != {len(b)}")
        for i,(x,y) in enumerate(zip(a,b)):
            same(f"{label}, checkpoint {i}", x,y)
        return
    if a != b:
        details = [key for key in a.keys() if a[key] != b.get(key)] if isinstance(a,dict) else []
        raise AssertionError(f"{label}: mismatch; fields {details}.")
def run_case(playwright, port, seed, fire_enabled, turns, output, movement=False):
    mode = 'fire' if fire_enabled else 'no-fire'
    if movement: mode += '-movement'
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':str(seed)}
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
            actions=[]
            pages[0].locator('#next-turn').click()
            pages[0].wait_for_function("Game.turn_count===0")
            for turn in range(turns):
                side=turn%2
                active=pages[side]; other=pages[1-side]
                active.wait_for_function(f"Game.turn_count==={turn}")
                if fire_enabled and turn in (0,1):
                    # Test only an exposed legal action using the currently active player's units.
                    action=active.evaluate("""() => {
                      let u = Units.getFriendlyUnits(Game.player).find(u=>u.getActionChoices().includes('start_fire'));
                      if (!u) return null;
                      Action.perform('unit_action',u,'start_fire');
                      return {turn:Game.turn_count,id:u.id,at:u.at(),action:'start_fire'};
                    }""")
                    if action is None: raise AssertionError(f'No legal fire action for player {side}; seed {seed}')
                    actions.append(action)
                if movement:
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
                if any(page.evaluate("Game.player_winner!==undefined") for page in pages): break
            assert not errs, errs
            assert not fire_enabled or sum(a.get('action')=='start_fire' for a in actions)==2, actions
            fuel=[sum(bool(t['fire'] or t['burned']) for row in trace['state']['terrain'] for t in row) for trace in histories[0]]
            assert fire_enabled == bool(max(fuel)), fuel
            end=[page.evaluate("Game.player_winner??null") for page in pages]
            if movement and end[0] is None:
                # Exercise the real end flow if the turn cap was reached before victory.
                pages[1].locator('#surrender').click()
                for page in pages: page.wait_for_function("Game.player_winner!==undefined")
                end=[page.evaluate("Game.player_winner??null") for page in pages]
                assert end==[0,0], end
                end_reason='surrender at bounded test cap'
            else: end_reason='natural victory' if end[0] is not None else 'turn cap'
            result={'end':end,'endReason':end_reason,'seed':seed,'mode':mode,'turns':turns,'actions':actions,'initial':start[0],'trace':histories[0],'fuelTiles':fuel}
            (output/f'{mode}.json').write_text(json.dumps(result,indent=2))
            print(f'{mode}: {len(histories[0])} matching half-turn checkpoints, {histories[0][-1]["state"]["rng"]["count"]} RNG draws; ignitions={sum(a.get('action')=='start_fire' for a in actions)}, affected tiles={max(fuel)}, ending={end_reason}',flush=True)
        except Exception:
            (output/f'{mode}-failure.json').write_text(json.dumps({'errors':errs,'checkpoints':histories or [page.evaluate("window.__syncProbe?.trace || []") for page in pages]},indent=2))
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
    args=parser.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        for fire in [False,True]:
            if args.mode=='fire' and not fire or args.mode=='no-fire' and fire: continue
            run_case(p,5079,args.seed,fire,args.turns,args.output,args.movement)
