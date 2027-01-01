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
        launch={'headless':True,'args':['--no-sandbox','--disable-gpu']}
        if os.getenv('CHROMIUM_PATH'):launch['executable_path']=os.environ['CHROMIUM_PATH']
        browsers=[p.chromium.launch(**launch) for _ in range(2)]
        pages=[b.new_page(viewport={'width':1300,'height':850}) for b in browsers]
        for i,page in enumerate(pages):
            page.goto(fixture['url'].rstrip('/')+'/game')
            page.locator('#token').fill(fixture['tokens'][i])
            page.locator('#connect').click()
            page.locator('#status[data-seq="0"]').wait_for(timeout=90000)
        seq=0;page=pages[0];id='side0_number0'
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
        plan(12,2);plan(11,2,True)
        assert unit()['plannedThisTurn'][-1]=={'x':12,'y':2}
        assert unit()['plannedTurns'][-1]=={'x':11,'y':2,'turn':2}
        assert tile(12,2).evaluate("e=>e.classList.contains('route-color-1')")
        assert tile(11,2).evaluate("e=>e.classList.contains('route-color-2')")
        assert tile(12,2).evaluate("e=>getComputedStyle(e,'::before').backgroundColor")!=tile(11,2).evaluate("e=>getComputedStyle(e,'::before').backgroundColor")
        assert all('plannedTurns' not in u and 'plannedPath' not in u for u in pages[1].evaluate('window.generalsFrame.view.enemies'))
        end(0);assert unit()['at']=={'x':12,'y':2}
        end(1);assert unit()['plannedThisTurn']==[{'x':11,'y':2}]
        end(0);assert unit()['at']=={'x':11,'y':2}
        print(json.dumps({'accepted':seq,'firstEnd':[12,2],'secondEnd':[11,2],'colorParity':True,'privatePath':True}))
        for b in browsers:b.close()
finally:
    server.terminate();server.wait(timeout=20)
