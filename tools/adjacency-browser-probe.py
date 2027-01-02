"""Two-browser local fixture for historically restored enemy-adjacent turn stops."""
import json, os, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
env={**os.environ,'PORT':'5096','GENERALS_TEST_SEED':'42','GENERALS_TEST_FIRE':'false',
     'GENERALS_TEST_FOG':'false'}
server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,
                        env=env,stdout=subprocess.PIPE,text=True)
try:
    fixture=json.loads(server.stdout.readline())
    with sync_playwright() as p:
        engine=os.getenv('BROWSER_ENGINE','chromium')
        launch={'headless':True}
        if engine=='chromium':
            launch['args']=['--no-sandbox','--disable-gpu']
            if os.getenv('CHROMIUM_PATH'):launch['executable_path']=os.environ['CHROMIUM_PATH']
        browsers=[getattr(p,engine).launch(**launch) for _ in range(2)]
        pages=[b.new_page(viewport={'width':1300,'height':850}) for b in browsers]
        for i,page in enumerate(pages):
            page.goto(fixture['url'].rstrip('/')+'/game')
            page.locator('#token').fill(fixture['tokens'][i])
            page.locator('#connect').click()
            page.locator('#status[data-seq="0"]').wait_for(timeout=90000)
        seq=0;page=pages[0];id='side0_number0'
        page.evaluate("""() => {
          window.menuEvents=[];
          document.addEventListener('contextmenu',e=>queueMicrotask(()=>window.menuEvents.push({prevented:e.defaultPrevented,shift:e.shiftKey})),true);
        }""")
        def ack():
            global seq
            seq+=1
            for q in pages:q.locator(f'#status[data-seq="{seq}"]').wait_for(timeout=90000)
        def unit():
            return next(u for u in page.evaluate('window.generalsFrame.view.own') if u['id']==id)
        def tile(x,y):
            return page.locator(f'.tile[data-x="{x}"][data-y="{y}"]')
        def plan(x,y,queue=False):
            page.locator(f'[data-unit="{id}"]').click()
            tile(x,y).click(button='right',modifiers=['Shift'] if queue else [])
            ack()
        def end(side):
            pages[side].locator('#end-turn').click();ack()
        plan(14,0);end(0);end(1)
        assert unit()['at']=={'x':7,'y':1}
        projection=page.evaluate('window.generalsFrame.view')
        highlighted={(int(t['x']),int(t['y'])) for t in page.locator('.tile.legal').evaluate_all('(ts)=>ts.map(t=>({x:t.dataset.x,y:t.dataset.y}))')}
        advertised={(a['target']['x'],a['target']['y']) for a in projection['actions'] if a['kind']=='move' and a['unitId']==id}
        assert highlighted==advertised
        assert page.locator('.enemy-stop-zone').count()>0
        assert tile(12,2).locator('.enemy-stop-zone').count()==1
        assert tile(12,2).evaluate("e=>e.classList.contains('legal')")
        tile(13,2).click()
        assert 'Estimated range' in page.locator('#range-note').inner_text()
        assert page.locator('.enemy-range-estimate').count()>0
        assert all('movement' not in u and 'plannedPath' not in u for u in projection['enemies'])
        plan(12,2)
        first=unit()['plannedPath']
        plan(11,2,True)
        assert unit()['plannedPath'][:len(first)]==first
        menus=page.evaluate('window.menuEvents')
        # Real physical right clicks are delivered, not synthetic DOM events.
        # Firefox's Shift modifier may deliberately bypass DOM menu dispatch;
        # every dispatched menu event must nevertheless have been cancelled.
        assert menus and all(m['prevented'] for m in menus),menus
        # Menu-free equivalent via Shift-left, same authoritative route.
        plan(12,2)
        prefix=unit()['plannedPath']
        tile(11,2).click(modifiers=['Shift']);ack()
        assert unit()['plannedPath'][:len(prefix)]==prefix
        assert unit()['plannedPath'][-1]=={'x':11,'y':2}
        # Reset the route, then test the accessible Queue here button for parity.
        plan(12,2)
        prefix=unit()['plannedPath']
        tile(11,2).click();page.locator('#queue-here').click();ack()
        assert unit()['plannedPath'][:len(prefix)]==prefix
        assert page.locator('.enemy-range-estimate').count()==0
        assert unit()['plannedThisTurn'][-1]=={'x':12,'y':2}
        assert unit()['plannedTurns'][-1]=={'x':11,'y':2,'turn':2}
        assert tile(12,2).evaluate("e=>e.classList.contains('route-color-1')")
        assert tile(11,2).evaluate("e=>e.classList.contains('route-color-2')")
        assert tile(12,2).evaluate("e=>getComputedStyle(e,'::before').backgroundColor")!=tile(11,2).evaluate("e=>getComputedStyle(e,'::before').backgroundColor")
        assert all('plannedTurns' not in u and 'plannedPath' not in u for u in pages[1].evaluate('window.generalsFrame.view.enemies'))
        end(0);assert unit()['at']=={'x':12,'y':2}
        end(1);assert unit()['plannedThisTurn']==[{'x':11,'y':2}]
        end(0);assert unit()['at']=={'x':11,'y':2}
        print(json.dumps({'accepted':seq,'firstEnd':[12,2],'secondEnd':[11,2],'colorParity':True,'privatePath':True,'queueButton':True,'knownInfluence':True,'estimatedEnemyRange':True}))
        for b in browsers:b.close()
finally:
    server.terminate();server.wait(timeout=20)
