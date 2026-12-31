"""Two independent real browsers using only private authoritative room frames."""
import argparse, json, os, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
CONNECT="""([url,token])=>new Promise((resolve,reject)=>{
    const ws=new WebSocket(url,['generals.v1','token.'+token]);
    const inbox=[], pending=[];
    ws.addEventListener('message',e=>{
      const frame=JSON.parse(e.data);
      const waiter=pending.shift();if(waiter)waiter(frame);else inbox.push(frame);
    });
    ws.addEventListener('error',()=>reject(new Error('socket error')));
    window.receive=()=>inbox.length?Promise.resolve(inbox.shift()):new Promise(r=>pending.push(r));
    window.send=value=>ws.send(JSON.stringify(value));
    ws.addEventListener('open',()=>{if(ws.protocol!=='generals.v1')reject(new Error('protocol'));else resolve(true)});
})"""
def move_for(view,unit):
    actions=[a for a in view['actions'] if a['kind']=='move' and a['unitId']==unit['id']]
    if not actions:return None
    return min(actions,key=lambda a:(abs(a['target']['x']-view['size']['width']/2),
      abs(a['target']['y']-view['size']['height']/2),a['target']['x'],a['target']['y']))
def run(seed,port,ui=False,screenshot=None):
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':str(seed)}
    with open(f'/tmp/generals-authority-{port}.log','w') as log:
        server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            fixture=json.loads(server.stdout.readline())
            url=fixture['url'].rstrip('/')
            websocket=url.replace('http://','ws://')+'/room/local'
            with sync_playwright() as p:
                opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**opts) for _ in range(2)]
                pages=[b.new_page() for b in browsers]
                def connect(side,reload=False):
                    page=pages[side]
                    if ui:
                        page.goto(url+'/play')
                        page.locator('#token').fill(fixture['tokens'][side]);page.locator('#connect').click()
                        page.wait_for_function('Boolean(window.generalsFrame)')
                        return page.evaluate('window.generalsFrame')
                    else:
                        page.goto(url+'/health')
                        page.evaluate(CONNECT,[websocket,fixture['tokens'][side]])
                        return page.evaluate('window.receive()')
                frames=[connect(side) for side in range(2)]
                if ui and screenshot:pages[0].screenshot(path=screenshot,full_page=True)
                seq=0
                hidden_inactive=0; fires=0
                def verify():
                    nonlocal hidden_inactive
                    for side,frame in enumerate(frames):
                        assert frame['type']=='state' and frame['seq']==seq
                        view=frame['view']
                        assert view['side']==side
                        assert all(u['side']==side for u in view['own'])
                        assert all(u['side']!=side and 'plannedTarget' not in u and 'supply' not in u for u in view['enemies'])
                        if view['turn']!=side:
                            assert not view['actions'] and not view['enemies']
                            hidden_inactive+=1
                def act(side,command):
                    nonlocal frames,seq
                    page=pages[side]
                    if ui:
                        if command['kind']=='endTurn':page.locator('#end-turn').click()
                        else:
                            page.locator('[data-unit="'+command['unitId']+'"]').click()
                            if command['kind']=='move':
                                p=command['target'];page.locator(f'[data-x="{p["x"]}"][data-y="{p["y"]}"]').click()
                            else: page.locator('[data-action="'+command['action']+'"]').click()
                    else:page.evaluate('value=>window.send(value)',{'seq':seq,'command':command})
                    seq+=1
                    if ui:
                        for p in pages:p.wait_for_function('n=>window.generalsFrame?.seq===n',arg=seq)
                        frames=[p.evaluate('window.generalsFrame') for p in pages]
                    else: frames=[page.evaluate('window.receive()') for page in pages]
                    verify()
                verify()
                t0=time.monotonic()
                for turn in range(25):
                    if frames[0]['view']['winner'] is not None:break
                    side=frames[0]['view']['turn']
                    if turn<2:
                        fire=next((a for a in frames[side]['view']['actions'] if a['kind']=='unitAction' and a['action']=='start_fire'),None)
                        if fire:act(side,fire);fires+=1
                    for unit in frames[side]['view']['own']:
                        move=move_for(frames[side]['view'],unit)
                        if move:act(side,move)
                    act(side,{'kind':'endTurn'})
                    if turn==2:
                        # Reopen one browser connection; no access to the other role.
                        frames[1]=connect(1,reload=True)
                        verify()
                winners=[f['view']['winner'] for f in frames]
                assert winners[0] is not None and winners[0]==winners[1],winners
                assert fires and hidden_inactive
                print(json.dumps({'winner':winners[0],'accepted':seq,'fires':fires,'privateInactiveFrames':hidden_inactive,
                  'playSeconds':round(time.monotonic()-t0,2),'ui':ui}),flush=True)
                for b in browsers:b.close()
        finally:
            server.terminate();server.wait(timeout=12)
if __name__=='__main__':
    subprocess.run(['node','prototype/headless/build.cjs'],cwd=ROOT,check=True)
    subprocess.run(['node','prototype/room/build-assets.cjs'],cwd=ROOT,check=True)
    parser=argparse.ArgumentParser()
    parser.add_argument('--seed',type=int,default=42)
    parser.add_argument('--port',type=int,default=5085)
    parser.add_argument('--ui',action='store_true')
    parser.add_argument('--screenshot')
    a=parser.parse_args();run(a.seed,a.port,a.ui,a.screenshot)
