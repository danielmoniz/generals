"""Verify actual legacy mouse/Shift/context clicks and concession against the
shared authoritative engine (run planning-parity.mjs on the output fixture)."""
import argparse, json, os, runpy, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
helpers=runpy.run_path(str(ROOT/'tools/browser-sync-probe.py'))
PROBE,wait_http,same=(helpers[k] for k in ('PROBE','wait_http','same'))

def run(output,port):
    with output.with_suffix('.log').open('w') as log:
        server=subprocess.Popen(['node','tools/seeded-browser-server.js'],cwd=ROOT,
            env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':'42'},stdout=log,stderr=subprocess.STDOUT)
        try:
            url=f'http://127.0.0.1:{port}/';wait_http(url)
            with sync_playwright() as p:
                opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**opts) for _ in range(2)]
                pages=[b.new_page() for b in browsers]
                errors=[]
                try:
                    for i,page in enumerate(pages):
                        page.on('pageerror',lambda error,i=i: errors.append((i,str(error))))
                        page.on('dialog',lambda dialog:dialog.accept())
                        page.goto(url)
                        page.wait_for_function("socket.connected && $('#online-users li').length > 0")
                        page.locator('#username').fill('PlanProbe'+str(i));page.locator('form.change-name button').click()
                        page.wait_for_function(f"my_username==='PlanProbe{i}'")
                    pages[0].wait_for_function("$('#online-users li').length===2")
                    pages[0].locator('li.user[username=PlanProbe1]').click()
                    pages[0].wait_for_function("window.game_type==='online' && $('#options').is(':visible')")
                    pages[1].wait_for_function("window.game_type==='online' && $('#options-waiting').is(':visible')")
                    pages[0].click('input[name=map_size][value=tiny]')
                    pages[0].click('#start-game')
                    for page in pages:page.wait_for_function("Game.played_already")
                    starts=[page.evaluate(PROBE) for page in pages];same('initial state',*starts)
                    a,b=pages
                    a.locator('#next-turn').click()
                    a.wait_for_function('Game.turn_count===0')
                    initial=a.evaluate('PlayerAPI.observe(0)')
                    unit=initial['own'][0]
                    uid=unit['id']
                    a.evaluate(f"Game.select(Units.getUnitById('{uid}',0))")
                    assert a.evaluate('Game.selected.id')==uid
                    actions=[]
                    def current_path():
                        return a.evaluate(f"Units.getUnitById('{uid}',0).move_target_path_list||[]")
                    def click_tile(x,y,kind):
                        bounds=a.locator('#stage').bounding_box()
                        tile=a.evaluate('Game.map_grid.tile');title=a.evaluate('Game.board_title.height')
                        px=bounds['x']+(x+.5)*tile['width']
                        py=bounds['y']+title+(y+.5)*tile['height']
                        if kind=='queueMove':a.keyboard.down('Shift')
                        a.mouse.click(px,py,button='right')
                        if kind=='queueMove':a.keyboard.up('Shift')
                        path=current_path()
                        if kind=='clearMove':
                            assert not path, path
                            cmd={'kind':kind,'unitId':uid}
                        else:
                            assert path and path[-1]=={'x':x,'y':y}, (kind,x,y,path,bounds)
                            cmd={'kind':kind,'unitId':uid,'target':{'x':x,'y':y}}
                        actions.append({'side':0,'command':cmd,'path':path})
                    click_tile(12,3,'planMove')
                    prefix=current_path()
                    assert len(prefix)>unit['maxMovement']
                    click_tile(14,4,'queueMove')
                    assert current_path()[:len(prefix)]==prefix
                    click_tile(unit['at']['x'],unit['at']['y'],'clearMove')
                    click_tile(12,3,'planMove')
                    click_tile(14,4,'queueMove')
                    a.locator('#next-turn').click()
                    actions.append({'side':0,'command':{'kind':'endTurn'}})
                    for page in pages:page.wait_for_function('Game.turn_count===1')
                    traces=[page.evaluate('window.__syncProbe.trace') for page in pages];same('peer checkpoints',*traces)
                    # Legacy permits the waiting player to concede.
                    a.locator('#surrender').click()
                    for page in pages:page.wait_for_function('Game.player_winner!==undefined')
                    assert [page.evaluate('Number(Game.player_winner)') for page in pages]==[1,1]
                    actions.append({'side':0,'command':{'kind':'surrender'}})
                    assert not errors, errors
                    output.write_text(json.dumps({'seed':42,'initialView':initial,'actions':actions,
                        'trace':[t['state'] for t in traces[0]],'winner':1},indent=2))
                    print('Real mouse and Shift-right-click: long path, queue, clear, turn, inactive surrender; two browsers matched',flush=True)
                finally:
                    for browser in browsers:browser.close()
        finally:
            server.terminate();server.wait(timeout=8)
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--output',type=Path,default=Path('/tmp/generals-planning.json'))
    parser.add_argument('--port',type=int,default=6089)
    args=parser.parse_args();args.output.parent.mkdir(parents=True,exist_ok=True)
    run(args.output,args.port)
