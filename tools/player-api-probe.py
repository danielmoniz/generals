"""Two real online players using separate JSON observations/actions.
Requires Python Playwright. Diagnostic assertions can inspect server-client
state; the decision function consumes only PlayerAPI.observe(side).
"""
import argparse, json, os, subprocess, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]

def choose(view):
    """Bounded rule-following baseline, not a claim of strategic intelligence."""
    actions=view['actions']
    for unit in view['own']:
        options=[a for a in actions if a.get('unitId')==unit['id']]
        # Choose a direction using only known map size and the legal choices.
        move=[a for a in options if a['kind']=='move']
        if move:
            return min(move,key=lambda a:(abs(a['target']['x']-view['size']['width']/2),
              abs(a['target']['y']-view['size']['height']/2),a['target']['x'],a['target']['y']))
    return {'kind':'endTurn'}

def run(seed,limit,port):
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':str(seed)}
    with open(f'/tmp/generals-api-{port}.log','w') as log:
        server=subprocess.Popen(['node','tools/seeded-browser-server.js'],cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT)
        try:
            url=f'http://127.0.0.1:{port}/'
            for _ in range(100):
                try:
                    urllib.request.urlopen(url,timeout=.5).close(); break
                except OSError: time.sleep(.1)
            else: raise RuntimeError('Server failed to boot')
            with sync_playwright() as p:
                opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'): opts['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**opts) for _ in range(2)]
                pages=[b.new_page() for b in browsers]
                errors=[]
                for side,page in enumerate(pages):
                    page.on('pageerror',lambda e:errors.append(str(e)))
                    page.on('dialog',lambda d:d.accept())
                    page.goto(url); page.wait_for_function("socket.connected && $('#online-users li').length>0")
                    page.locator('#username').fill(f'PlayerAPI{side}')
                    page.locator('form.change-name button').click()
                    page.wait_for_function(f"my_username==='PlayerAPI{side}'")
                pages[0].wait_for_function("$('#online-users li').length===2")
                pages[0].locator('li.user[username=PlayerAPI1]').click()
                pages[0].wait_for_function("'online'===window.game_type && $('#options').is(':visible')")
                pages[0].click('input[name=map_size][value=tiny]')
                pages[0].click('#start-game')
                for page in pages: page.wait_for_function('Game.played_already')
                pages[0].click('#next-turn')
                pages[0].wait_for_function('Game.turn_count===0')
                commands=0; hidden=0; observations=0
                t0=time.monotonic()
                for turn in range(limit):
                    side=turn%2; page=pages[side]
                    page.wait_for_function(f'Game.turn_count==={turn} || Game.player_winner!==undefined')
                    view=page.evaluate('(side)=>PlayerAPI.observe(side)',side)
                    if view['winner'] is not None: break
                    assert view['side']==side and view['turn']==side
                    inactive=pages[1-side].evaluate('(side)=>PlayerAPI.observe(side)',1-side)
                    assert not inactive['actions'] and not inactive['enemies']
                    assert all(not t['visible'] for column in inactive['terrain'] for t in column)
                    # Check private fields and absence of hidden enemy positions.
                    diagnostics=page.evaluate('''side=>{
                        const v=PlayerAPI.observe(side), pts=LineOfSight.getPointsInSight(side);
                        const hidden=Units.getEnemyUnits(side).filter(u=>u.alive && !(pts[u.at().x]&&pts[u.at().x][u.at().y]));
                        return {hidden:hidden.length,leak:v.enemies.some(u=>hidden.some(h=>h.id===u.id)),
                          enemyPrivate:v.enemies.some(u=>'plannedTarget' in u||'supply' in u),
                          wrongSideAction:v.actions.some(a=>a.unitId!==undefined&&!v.own.some(u=>u.id===a.unitId))};
                    }''',side)
                    assert not diagnostics['leak'] and not diagnostics['enemyPrivate'] and not diagnostics['wrongSideAction'],diagnostics
                    hidden+=diagnostics['hidden']; observations+=1
                    if turn==0:
                        for invalid in [{'kind':'move','unitId':-999,'target':{'x':0,'y':0}},
                                        {'kind':'endTurn','side':side},{'kind':'unitAction','unitId':view['own'][0]['id'],'action':'siege'}]:
                            assert page.evaluate('''([side,cmd])=>{try{PlayerAPI.perform(side,cmd);return false}catch(e){return e.message==='invalid-action'}}''',[side,invalid])
                    # Plan at most one exposed move for each friendly unit, refreshing
                    # observations after every decision. Actual movement is on end turn.
                    for unit in view['own']:
                        view=page.evaluate('(side)=>PlayerAPI.observe(side)',side)
                        scoped={**view,'own':[u for u in view['own'] if u['id']==unit['id']]}
                        action=choose(scoped)
                        if action['kind']=='endTurn': continue
                        page.evaluate('([side,c])=>PlayerAPI.perform(side,c)',[side,action]); commands+=1
                    page.evaluate('side=>PlayerAPI.perform(side,{kind:"endTurn"})',side); commands+=1
                    for other in pages:
                        other.wait_for_function(f'Game.turn_count==={turn+1} || Game.player_winner!==undefined',timeout=15000)
                    if errors: raise RuntimeError(errors)
                    if page.evaluate('Game.player_winner!==undefined'): break
                winners=[p.evaluate('Game.player_winner??null') for p in pages]
                assert winners[0] is not None and winners[0]==winners[1],winners
                assert hidden>0,'No hidden enemy case exercised'
                result={'seed':seed,'winner':winners[0],'commands':commands,'observations':observations,
                     'hiddenEnemyObservations':hidden,'seconds':round(time.monotonic()-t0,2),'errors':errors}
                print(json.dumps(result),flush=True)
                for b in browsers:b.close()
                return result
        finally:
            server.terminate(); server.wait(timeout=8)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--seed',type=int,default=42)
    parser.add_argument('--turns',type=int,default=25)
    parser.add_argument('--port',type=int,default=5083)
    args=parser.parse_args();run(args.seed,args.turns,args.port)
