"""Actual local two-role combat reports, own ongoing events and fog scoping."""
import json, os, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
env={**os.environ,'PORT':'5297','GENERALS_TEST_SEED':'7','GENERALS_TEST_FIRE':'false',
     'GENERALS_TEST_CITY_SUPPLY':'false','GENERALS_TEST_FOG':'true','GENERALS_TEST_LOCATION':'black_forest',
     'GENERALS_TEST_FACTIONS':json.dumps(['romans','carthage'])}
server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,text=True)
try:
    cfg=json.loads(server.stdout.readline());url=cfg['url'].rstrip('/')+'/game'
    with sync_playwright() as p:
        launch={'headless':True,'args':['--no-sandbox','--disable-gpu']}
        if os.getenv('CHROMIUM_PATH'):launch['executable_path']=os.environ['CHROMIUM_PATH']
        browser=p.chromium.launch(**launch)
        pages=[browser.new_page(viewport={'width':1594,'height':970}) for _ in range(2)];errors=[]
        def connect(i):
            page=pages[i];page.goto(url);page.locator('#token').fill(cfg['tokens'][i]);page.locator('#connect').click()
            page.locator('#status[data-seq]').wait_for(timeout=90000)
        for i,q in enumerate(pages):q.on('pageerror',lambda e:errors.append(str(e)));connect(i)
        seq=0
        def frame(i):return pages[i].evaluate('window.generalsFrame')
        def ack():
            global seq
            seq+=1
            for q in pages:q.locator(f'#status[data-seq="{seq}"]').wait_for(timeout=90000)
        for _ in range(4):
            side=frame(0)['view']['turn'];q=pages[side]
            for unit in frame(side)['view']['own']:
                v=frame(side)['view'];moves=[a for a in v['actions'] if a['kind']=='move' and a['unitId']==unit['id']]
                if not moves:continue
                cmd=min(moves,key=lambda a:(abs(a['target']['x']-v['size']['width']/2),abs(a['target']['y']-v['size']['height']/2),a['target']['x'],a['target']['y']))
                q.locator(f'[data-unit="{unit["id"]}"]').click();at=cmd['target'];q.locator(f'.tile[data-x="{at["x"]}"][data-y="{at["y"]}"]').click(button='right');ack()
            q.locator('#end-turn').click();ack()
        before=[frame(i) for i in range(2)]
        for i,q in enumerate(pages):
            view=before[i]['view'];b=view['activeBattles'][0];own=b['own'];panel=q.locator('#active-battles .battle-summary');assert panel.count()==1 and panel.is_visible()
            assert f'{own["active"]:,} active · {own["injured"]:,} injured · {own["quantity"]:,} total' in panel.inner_text()
            assert f'{own["casualties"]:,} casualties last resolution' in panel.inner_text()
            assert all(u['name'] in panel.inner_text() and f'Rank {u["rank"]}' in panel.inner_text() for u in own['units'])
            if i==1:
                assert b['opponent'] is None and not view['enemies']
                assert 'Opponent details currently out of sight.' in panel.inner_text()
                assert any(u['event']=='killed' and u['name'] in panel.inner_text() for u in own['updates'])
                assert all(u['name'] not in panel.inner_text() for u in before[0]['view']['activeBattles'][0]['own']['units'])
            else:
                assert b['opponent'] and all(u['name'] in panel.inner_text() for u in b['opponent']['units'])
            q.locator('#disconnect').click();connect(i);assert frame(i)==before[i]
        assert not errors,errors
        print(json.dumps({'activeBattleUI':True,'events':seq,'visibleOpponent':True,'inactiveOpponentHidden':True,'ownOngoingUpdate':True,'reconnectExact':True,'errors':errors}),flush=True)
        browser.close()
finally:
    server.terminate();server.wait(timeout=20)
