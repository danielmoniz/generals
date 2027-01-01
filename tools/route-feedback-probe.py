"""Real local workerd + two browsers; simulated command latency and rejection.
No external connection, credentials, or game state are used.
"""
import argparse,json,os,subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
INSTRUMENT="""(() => {
  const send=WebSocket.prototype.send;
  window.routeDelay=0;window.staleNext=false;window.routeSends=0;
  window.routeTiming={};
  new MutationObserver(()=>{
    if(window.routeTiming.start!==undefined&&window.routeTiming.marker===undefined&&document.querySelector('.pending-target'))window.routeTiming.marker=performance.now()
  }).observe(document,{childList:true,subtree:true,attributes:true});
  WebSocket.prototype.send=function(data){
    window.routeSends++;const msg=JSON.parse(data);
    if(window.staleNext){window.staleNext=false;msg.seq-=1;}
    const payload=JSON.stringify(msg),socket=this;
    window.routeTiming={start:performance.now()};
    const transmit=()=>{if(socket.readyState===1){window.routeTiming.wire=performance.now();send.call(socket,payload)}};
    if(window.routeDelay)setTimeout(transmit,window.routeDelay);
    else transmit();
  };
})()"""
def run(port):
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_CITY_SUPPLY':'true'}
    with open(f'/tmp/generals-route-feedback-{port}.log','w') as log:
        server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            fixture=json.loads(server.stdout.readline());url=fixture['url'].rstrip('/')
            with sync_playwright() as p:
                launch={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):launch['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**launch) for _ in range(2)]
                pages=[b.new_page(viewport={'width':1300,'height':850}) for b in browsers]
                def connect(i,first=False):
                    page=pages[i]
                    if first:page.add_init_script(INSTRUMENT)
                    page.goto(url+'/game')
                    page.locator('#room').fill('local')
                    page.locator('#token').fill(fixture['tokens'][i])
                    page.locator('#connect').click()
                    page.locator('#status[data-seq]').wait_for(timeout=90000)
                connect(0,True);connect(1,True)
                page=pages[0]
                uid=page.evaluate('window.generalsFrame.view.own[0].id')
                page.locator(f'[data-unit="{uid}"]').click()
                def view():return page.evaluate('window.generalsFrame')
                def unit():return next(u for u in view()['view']['own'] if u['id']==uid)
                def tile(x,y):return page.locator(f'[data-x="{x}"][data-y="{y}"]')
                page.evaluate("window.initialBoardTile=document.querySelector('.tile');window.routeDelay=5000")
                tile(12,3).click(button='right')
                assert tile(12,3).evaluate("e=>e.classList.contains('pending-target')")
                assert view()['seq']==0 and not unit()['plannedPath']
                assert page.evaluate("window.initialBoardTile===document.querySelector('.tile')")
                # During the simulated 5-second pending command, selecting
                # another army and inspecting terrain remain local. F cannot send while pending.
                other=view()['view']['own'][1]
                page.locator(f'[data-unit="{other["id"]}"]').click()
                assert page.locator(f'[data-unit="{other["id"]}"]').evaluate("e=>e.classList.contains('selected')")
                assert page.locator(f'[data-unit="{uid}"]').evaluate("e=>e.classList.contains('pending-unit')")
                assert page.locator('.pending-target').count()==0
                # Context menu is prevented even when orders are locked.
                assert tile(12,3).evaluate("e=>{const ev=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});e.dispatchEvent(ev);return ev.defaultPrevented}")
                tile(12,3).click()
                assert '(12,3)' in page.locator('#tile-info').inner_text()
                page.keyboard.press('f')
                assert page.evaluate('window.routeSends')==1 and view()['seq']==0
                page.locator(f'[data-unit="{uid}"]').click()
                assert tile(12,3).evaluate("e=>e.classList.contains('pending-target')")
                for q in pages:q.locator('#status[data-seq="1"]').wait_for(timeout=90000)
                assert page.locator('.pending-target').count()==0
                timing=page.evaluate('window.routeTiming')
                assert timing['start']<=timing['marker']<timing['wire'],timing
                feedback_ms=round(timing['marker']-timing['start'],2)
                assert page.evaluate("window.initialBoardTile===document.querySelector('.tile')")
                u=unit();assert 0<len(u['plannedThisTurn'])<len(u['plannedPath'])
                assert u['plannedThisTurn']==u['plannedPath'][:len(u['plannedThisTurn'])]
                assert page.locator('.planned-now').count()>0 and page.locator('.planned-later').count()>0
                assert page.locator('.planned-now').first.evaluate("e=>getComputedStyle(e,'::before').backgroundColor")!=page.locator('.planned-later').first.evaluate("e=>getComputedStyle(e,'::before').backgroundColor")
                prior=u['plannedPath']
                # The second side may not see our private planned route.
                assert all('plannedThisTurn' not in e and 'plannedPath' not in e for e in pages[1].evaluate('window.generalsFrame.view.enemies'))
                page.evaluate("window.staleNext=true")
                tile(14,4).click(button='right')
                assert tile(14,4).evaluate("e=>e.classList.contains('pending-target')")
                page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                assert page.locator('.pending-target').count()==0 and view()['seq']==1
                assert unit()['plannedPath']==prior
                # Reconnect receives a fresh authoritative frame, not a stale
                # local estimate. Then an ordinary edit is again accepted.
                page.locator('#disconnect').click()
                page.locator('#join-form').wait_for();connect(0)
                assert view()['seq']==1 and unit()['plannedPath']==prior
                page.locator(f'[data-unit="{uid}"]').click()
                tile(14,4).click(button='right',modifiers=['Shift'])
                for q in pages:q.locator('#status[data-seq="2"]').wait_for(timeout=90000)
                assert unit()['plannedPath'][:len(prior)]==prior
                assert page.locator('.pending-target').count()==0
                tile(2,2).click(button='right',modifiers=['Shift'])
                for q in pages:q.locator('#status[data-seq="3"]').wait_for(timeout=90000)
                tile(14,4).click(button='right',modifiers=['Shift'])
                for q in pages:q.locator('#status[data-seq="4"]').wait_for(timeout=90000)
                earliest={}
                for part in unit()['plannedTurns']:
                    earliest.setdefault((part['x'],part['y']),part['turn'])
                assert max(part['turn'] for part in unit()['plannedTurns'])>=4
                for (x,y),turn in earliest.items():
                    t=tile(x,y)
                    assert t.evaluate(f"e=>e.classList.contains('route-color-{(turn-1)%4+1}')")
                    assert t.evaluate("e=>e.classList.contains('planned-now')")== (turn==1)
                # Actual text entry must not dispatch an otherwise legal F.
                action=next(a for a in view()['view']['actions'] if a['kind']=='unitAction' and a['action']=='start_fire')
                page.locator(f'[data-unit="{action["unitId"]}"]').click()
                page.locator('#admin-panel summary').click()
                page.locator('#admin-room').fill('local')
                page.locator('#admin-room').press('f')
                assert page.locator('#admin-room').input_value()=='localf'
                assert view()['seq']==4
                page.locator('#admin-panel summary').click()
                # Overlay checkbox focus was previously swallowed by the blanket
                # INPUT key guard. F remains legal after the route ACK.
                page.locator('#overlay-sight').focus()
                page.keyboard.press('f')
                for q in pages:q.locator('#status[data-seq="5"]').wait_for(timeout=90000)
                assert 'F fire' in page.locator('#board-caption').inner_text()
                assert 'Shift+F' not in page.locator('#board-caption').inner_text()
                print(json.dumps({'feedbackMs':feedback_ms,'delayedSendMs':5000,'currentTiles':page.locator('.planned-now').count(),'futureTiles':page.locator('.planned-later').count(),'staleRejected':True,'reconnect':True,'preservedMapNodes':True}),flush=True)
                for b in browsers:b.close()
        finally:
            server.terminate();server.wait(timeout=15)
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=5279)
    run(parser.parse_args().port)
