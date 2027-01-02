"""Bounded medium-map desktop/mobile UI smoke using a private local created room."""
import argparse, json, os, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]

def run(port, output):
    output.mkdir(parents=True,exist_ok=True)
    env={**os.environ,'PORT':str(port),'GENERALS_WIRE_PACKING':'1','GENERALS_MAX_FRAME_BYTES':'262144'}
    with (output/'server.log').open('w') as log:
        server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            fixture=json.loads(server.stdout.readline())
            base=fixture['url'].rstrip('/')
            with sync_playwright() as p:
                options={'headless':True,'args':['--no-sandbox','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):options['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**options) for _ in range(2)]
                desktop=browsers[0].new_page(viewport={'width':1594,'height':970})
                mobile=browsers[1].new_page(viewport={'width':390,'height':844},has_touch=True,is_mobile=True)
                errors=[];assets=set();pages=[desktop,mobile];wire_frames=[];last_raw={}
                for page in pages:
                    page.on('pageerror',lambda error:errors.append(str(error)))
                    def receive(payload):
                        raw=json.loads(payload)
                        if raw.get('type')!='state':return
                        wire_frames.append((len(payload.encode('utf8')),raw.get('wire')))
                        last_raw[raw['view']['side']]=raw
                    page.on('websocket',lambda ws:ws.on('framereceived',receive))
                    page.on('response',lambda response:assets.add(response.url) if '/game-assets/' in response.url and response.status==200 else errors.append(f'{response.status} {response.url}') if response.status>=400 else None)
                desktop.goto(base+'/game')
                desktop.locator('#setup-key').fill(fixture['setupSecret'])
                desktop.locator('#map-size').select_option('large')
                desktop.locator('#faction0').select_option('aztecs')
                desktop.locator('#faction1').select_option('romans')
                start=time.monotonic();desktop.locator('#create').click()
                desktop.locator('#status[data-seq="0"]').wait_for(timeout=90000)
                create_seconds=round(time.monotonic()-start,2)
                room=desktop.locator('#invite-room').inner_text();token=desktop.locator('#invite-token').inner_text()
                desktop.locator('#hide-invite').click() # Never capture invitation token in screenshot.
                mobile.goto(base+'/game');mobile.locator('#room').fill(room)
                mobile.locator('#token').fill(token);mobile.locator('#connect').click()
                mobile.locator('#status[data-seq="0"]').wait_for(timeout=90000)
                def frame(page):return page.evaluate('window.generalsFrame')
                def layout(page):
                    return page.evaluate("""() => {
                       const b=document.querySelector('#board-wrap');
                       const board=document.querySelector('#board');
                       return {viewport:innerWidth,bodyWidth:document.documentElement.scrollWidth,
                         boardWidth:board.scrollWidth,boardHeight:board.scrollHeight,scrollWidth:b.scrollWidth,
                         clientWidth:b.clientWidth,tiles:board.children.length};
                    }""")
                setups=[layout(page) for page in pages]
                assert all(x['tiles']==40*23 for x in setups),setups
                # Fit shows the entire desktop map; mobile keeps readable tiles
                # in its independently scrollable viewport.
                assert setups[0]['scrollWidth']<=setups[0]['clientWidth']+1 and setups[1]['scrollWidth']>setups[1]['clientWidth'],setups
                assert all(x['bodyWidth']<=x['viewport']+1 for x in setups),setups
                for side,page in enumerate(pages):
                    assert frame(page)['view']['factions']==['aztecs','romans']
                    assert frame(page)['view']['side']==side
                seq=0;timings=[];touch_occupied=None
                def wait_next():
                    nonlocal seq
                    seq+=1
                    for page in pages:page.locator(f'#status[data-seq="{seq}"]').wait_for(timeout=90000)
                    assert all(frame(page)['seq']==seq for page in pages)
                for side,page in enumerate(pages):
                    view=frame(page)['view']
                    assert view['turn']==side
                    moves=[a for a in view['actions'] if a['kind']=='move']
                    def occupied(a):
                        return any(u['id']!=a['unitId'] and u['at']==a['target'] for u in view['own'])
                    if side==1:
                        occupied_move=next((a for a in moves if occupied(a)),None)
                        if occupied_move:
                            page.locator('[data-unit="'+occupied_move['unitId']+'"]').tap()
                            page.locator('#plan-mode').tap()
                            t=occupied_move['target']
                            page.locator(f'[data-x="{t["x"]}"][data-y="{t["y"]}"]').tap()
                            touch_occupied={
                                'requestedUnit':occupied_move['unitId'],'target':t,
                                'selectedUnit':page.locator('.unit-card.selected').get_attribute('data-unit'),
                                'moveButtonOffered':page.locator('#move-here').count()>0}
                            assert touch_occupied['selectedUnit']==occupied_move['unitId'] and touch_occupied['moveButtonOffered'],touch_occupied
                            print('OCCUPIED_TOUCH '+json.dumps(touch_occupied),flush=True)
                            page.locator('#move-here').tap();wait_next()
                            assert next(u for u in frame(page)['view']['own'] if u['id']==occupied_move['unitId'])['plannedTarget']==t
                    move=next(a for a in moves if not occupied(a))
                    page.locator('[data-unit="'+move['unitId']+'"]').click()
                    target=move['target']
                    tile=page.locator(f'[data-x="{target["x"]}"][data-y="{target["y"]}"]')
                    start=time.monotonic()
                    if side==0:tile.click(button='right')
                    else:
                        page.locator('#plan-mode').tap()
                        tile.tap()
                        print('EMPTY_TOUCH '+json.dumps({'unit':move['unitId'],'target':target,
                            'selectedUnit':page.locator('.unit-card.selected').get_attribute('data-unit'),
                            'moveButtonOffered':page.locator('#move-here').count()>0}),flush=True)
                        page.locator('#move-here').tap()
                    wait_next()
                    assert next(u for u in frame(page)['view']['own'] if u['id']==move['unitId'])['plannedTarget']==target
                    timings.append(round(time.monotonic()-start,3))
                    assert page.locator('.tile.planned').count()>0
                    page.locator('#end-turn').click()
                    wait_next()
                # Zoom changes board size, not the underlying game or its seq.
                desktop.locator('#zoom').select_option('48')
                assert layout(desktop)['boardWidth']>=40*48
                assert layout(desktop)['scrollWidth']>layout(desktop)['clientWidth']
                assert frame(desktop)['seq']==seq
                # Screenshots contain only game panel, no invitation/auth fields.
                desktop.locator('#zoom').select_option('fit')
                desktop.locator('#game').screenshot(path=output/'desktop-large.png')
                mobile.locator('#game').screenshot(path=output/'mobile-large.png')
                assert not errors,errors
                assert wire_frames and all(n<=262144 and v==1 for n,v in wire_frames),wire_frames
                for side,page in enumerate(pages):
                    raw=last_raw[side];expected=json.loads(json.dumps(raw));packed=expected['view']['terrain'];shapes=packed['shapes']
                    expected['view']['terrain']=[[dict(zip(shapes[t[0]],t[1:])) for t in col] for col in packed['tiles']]
                    expected.pop('wire');expected.pop('requestId',None)
                    assert frame(page)==expected
                # Real reconnection must decode the full packed current state.
                old=frame(mobile);mobile.reload();mobile.locator('#room').fill(room);mobile.locator('#token').fill(token);mobile.locator('#connect').click()
                mobile.locator(f'#status[data-seq="{seq}"]').wait_for(timeout=90000);assert frame(mobile)==old
                print('WIRE_MAX '+str(max(n for n,v in wire_frames)),flush=True)
                print(json.dumps({'layout':setups,'accepted':seq,'createSeconds':create_seconds,'moveSeconds':timings,
                    'assetsLoaded':len(assets),'touchOccupied':touch_occupied,'errors':errors}),flush=True)
                for browser in browsers:browser.close()
        finally:
            server.terminate();server.wait(timeout=15)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=5114)
    parser.add_argument('--output',type=Path,default=Path('/tmp/generals-medium-ui'))
    args=parser.parse_args();run(args.port,args.output)
