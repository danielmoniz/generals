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
  window.routeTiming={};window.routeClickStart=undefined;
  document.addEventListener('pointerdown',e=>{if(e.button===2)window.routeClickStart=performance.now()},true);
  new MutationObserver(()=>{
    if(window.routeTiming.start!==undefined&&window.routeTiming.marker===undefined&&document.querySelector('.pending-target'))window.routeTiming.marker=performance.now();
    if(window.routeTiming.start!==undefined&&window.routeTiming.colored===undefined&&document.querySelector('.optimistic-route.route-color-1'))window.routeTiming.colored=performance.now()
  }).observe(document,{childList:true,subtree:true,attributes:true});
  WebSocket.prototype.send=function(data){
    window.routeSends++;const msg=JSON.parse(data);
    if(window.staleNext){window.staleNext=false;msg.seq-=1;}
    const payload=JSON.stringify(msg),socket=this;
    window.routeTiming={start:window.routeClickStart??performance.now()};window.routeClickStart=undefined;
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
                launch={'headless':True,'args':['--no-sandbox','--disable-gpu']}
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
                assert tile(12,3).evaluate("e=>e.classList.contains('planned') && getComputedStyle(e,'::before').backgroundColor !== 'rgba(0, 0, 0, 0)'")
                assert tile(12,3).evaluate("e=>getComputedStyle(e,'::before').outlineStyle")== 'dashed'
                # Actual colored route, not merely a pending target, appears
                # while the server has not received the delayed command.
                assert page.locator('.optimistic-route.route-color-1').count()>0
                assert page.locator('.optimistic-route.route-color-2').count()>0
                def colors():
                    return page.locator('.tile.planned').evaluate_all("(tiles)=>tiles.map(t=>[t.dataset.x,t.dataset.y,...[...t.classList].filter(c=>c.startsWith('route-color-'))]).sort()")
                optimistic=colors()
                assert page.evaluate("window.initialBoardTile===document.querySelector('.tile')")
                # During the simulated 5-second pending command, selecting
                # another army and inspecting terrain remain local. F cannot send while pending.
                other=view()['view']['own'][1]
                page.locator(f'[data-unit="{other["id"]}"]').click()
                assert page.locator(f'[data-unit="{other["id"]}"]').evaluate("e=>e.classList.contains('selected')")
                assert page.locator(f'[data-unit="{uid}"]').evaluate("e=>e.classList.contains('pending-unit')")
                assert page.locator('.pending-target').count()==0
                assert page.locator('.optimistic-route').count()==0
                # Context menu is prevented even when orders are locked.
                assert tile(12,3).evaluate("e=>{const ev=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});e.dispatchEvent(ev);return ev.defaultPrevented}")
                tile(12,3).click()
                assert '(12,3)' in page.locator('#tile-info').inner_text()
                page.keyboard.press('f')
                assert page.evaluate('window.routeSends')==1 and view()['seq']==0
                page.locator(f'[data-unit="{uid}"]').click()
                assert tile(12,3).evaluate("e=>e.classList.contains('pending-target')")
                assert colors()==optimistic
                for q in pages:q.locator('#status[data-seq="1"]').wait_for(timeout=90000)
                assert page.locator('.pending-target').count()==0
                timing=page.evaluate('window.routeTiming')
                assert timing['start']<=timing['colored']<timing['wire'],timing
                feedback_ms=round(timing['marker']-timing['start'],2)
                colored_ms=round(timing['colored']-timing['start'],2)
                assert colored_ms<300, timing
                assert colors()==optimistic and page.locator('.optimistic-route').count()==0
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
                assert unit()['plannedPath']==prior and page.locator('.optimistic-route').count()==0
                assert colors()==optimistic
                # Reconnect receives a fresh authoritative frame, not a stale
                # local estimate. Then an ordinary edit is again accepted.
                page.locator('#disconnect').click()
                page.locator('#join-form').wait_for();connect(0)
                assert view()['seq']==1 and unit()['plannedPath']==prior
                page.locator(f'[data-unit="{uid}"]').click()
                page.evaluate("window.routeDelay=1000")
                tile(14,4).click(button='right',modifiers=['Shift'])
                assert page.locator('.optimistic-route').count()>0 and view()['seq']==1
                queued=colors()
                for q in pages:q.locator('#status[data-seq="2"]').wait_for(timeout=90000)
                assert unit()['plannedPath'][:len(prior)]==prior
                assert colors()==queued and page.locator('.optimistic-route').count()==0
                page.evaluate("window.routeDelay=0")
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
                actor=next(u for u in view()['view']['own'] if u['id']==action['unitId'])
                x,y=actor['at']['x'],actor['at']['y'];before_fire=view()
                page.evaluate("window.routeDelay=1200;window.staleNext=true")
                page.keyboard.press('f')
                fire_marker=tile(x,y).locator('.pending-effect[data-action="start_fire"]')
                assert fire_marker.count()==1 and fire_marker.locator('.tile-art').count()==1
                assert view()==before_fire and 'awaiting server' in page.locator('#action-result').inner_text()
                assert pages[1].locator('.pending-effect').count()==0
                page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                assert fire_marker.count()==0 and view()==before_fire and page.locator('#action-result').inner_text()==''
                page.keyboard.press('f')
                assert fire_marker.count()==1 and view()==before_fire
                # Repeated F cannot send a duplicate order.
                sends=page.evaluate('window.routeSends');page.keyboard.press('f')
                assert page.evaluate('window.routeSends')==sends
                for q in pages:q.locator('#status[data-seq="5"]').wait_for(timeout=90000)
                assert fire_marker.count()==0 and view()['view']['terrain'][x][y]['fire']
                assert 'Fire started.' in page.locator('#action-result').inner_text()
                assert 'F fire' in page.locator('#board-caption').inner_text()
                assert 'Shift+F' not in page.locator('#board-caption').inner_text()
                # A real same-role competing tab wins this revision while the
                # first tab's command is delayed. Its authoritative path must
                # replace the preview immediately, with no unlock/resend until
                # the first tab's own correlated stale receipt arrives.
                # Chromium single-process mode supports only one browser context.
                third_browser=p.chromium.launch(**launch)
                third=third_browser.new_page(viewport={'width':1300,'height':850})
                third.goto(url+'/game')
                third.locator('#room').fill('local')
                third.locator('#token').fill(fixture['tokens'][0])
                third.locator('#connect').click()
                third.locator('#status[data-seq="5"]').wait_for(timeout=90000)
                page.locator(f'[data-unit="{uid}"]').click()
                page.evaluate("window.routeDelay=5000")
                sends_before=page.evaluate('window.routeSends')
                tile(12,3).click(button='right')
                assert page.locator('.optimistic-route').count()>0
                third.locator(f'[data-unit="{uid}"]').click()
                third.locator('.tile[data-x="2"][data-y="2"]').click(button='right')
                for q in pages+[third]:q.locator('#status[data-seq="6"]').wait_for(timeout=90000)
                assert page.locator('.optimistic-route').count()==0
                assert page.locator(f'[data-unit="{uid}"]').evaluate("e=>e.classList.contains('pending-unit')")
                assert unit()['plannedTarget']=={'x':2,'y':2}
                tile(14,4).click(button='right')
                assert page.evaluate('window.routeSends')==sends_before+1
                page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                assert page.locator('.pending-unit').count()==0 and view()['seq']==6
                assert unit()['plannedTarget']=={'x':2,'y':2}
                assert unit()['plannedPath']==next(u['plannedPath'] for u in third.evaluate('window.generalsFrame.view.own') if u['id']==uid)
                third_browser.close()
                # Fast multi-leg input before the first ACK must show the full
                # preview immediately while serializing all transmitted seqs.
                page.evaluate("window.routeDelay=1800")
                sends=page.evaluate('window.routeSends')
                tile(12,3).click(button='right')
                tile(14,4).click(button='right',modifiers=['Shift'])
                tile(2,2).click(button='right',modifiers=['Shift'])
                assert view()['seq']==6 and page.evaluate('window.routeSends')==sends+1
                assert tile(2,2).evaluate("e=>e.classList.contains('pending-target') && e.classList.contains('planned')")
                assert '2 queued waypoints' in page.locator('#turn-hint').inner_text()
                before_ack=colors()
                for q in pages:q.locator('#status[data-seq="7"]').wait_for(timeout=90000)
                leg1=unit()['plannedPath']
                for q in pages:q.locator('#status[data-seq="8"]').wait_for(timeout=90000)
                leg2=unit()['plannedPath'];assert leg2[:len(leg1)]==leg1 and len(leg2)>len(leg1)
                for q in pages:q.locator('#status[data-seq="9"]').wait_for(timeout=90000)
                leg3=unit()['plannedPath'];assert leg3[:len(leg2)]==leg2 and len(leg3)>len(leg2)
                assert page.evaluate('window.routeSends')==sends+3
                assert colors()==before_ack and page.locator('.pending-target').count()==0
                assert all('plannedPath' not in e for e in pages[1].evaluate('window.generalsFrame.view.enemies'))
                # Rejected parent order cancels unreleased waypoints; reconnect
                # similarly discards unsubmitted intentions and renders server.
                page.evaluate("window.staleNext=true")
                sends=page.evaluate('window.routeSends')
                tile(12,3).click(button='right');tile(14,4).click(button='right',modifiers=['Shift'])
                page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                assert view()['seq']==9 and unit()['plannedPath']==leg3 and page.evaluate('window.routeSends')==sends+1
                assert colors()==before_ack and page.locator('.pending-target').count()==0
                page.evaluate("window.routeDelay=5000")
                tile(12,3).click(button='right');tile(14,4).click(button='right',modifiers=['Shift'])
                page.locator('#disconnect').click()
                page.locator('#join-form').wait_for();connect(0)
                assert view()['seq']==9 and unit()['plannedPath']==leg3 and page.locator('.pending-target').count()==0
                # The fixture includes fresh farms under own units. Test
                # pending sprite without making up supply amounts.
                pillage=next(a for a in view()['view']['actions'] if a['kind']=='unitAction' and a['action']=='pillage')
                actor=next(u for u in view()['view']['own'] if u['id']==pillage['unitId']);x,y=actor['at']['x'],actor['at']['y']
                page.locator(f'[data-unit="{actor["id"]}"]').click()
                page.evaluate("window.routeDelay=1200;window.staleNext=true")
                before_pillage=view()
                page.locator('[data-action="pillage"]').click()
                marker=tile(x,y).locator('.pending-effect[data-action="pillage"]')
                assert marker.count()==1 and marker.locator('.tile-art').count()==1 and view()==before_pillage
                page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                assert marker.count()==0 and view()==before_pillage
                page.locator('[data-action="pillage"]').click()
                assert marker.count()==1 and view()==before_pillage
                for q in pages:q.locator('#status[data-seq="10"]').wait_for(timeout=90000)
                assert marker.count()==0 and view()['view']['terrain'][x][y]['pillaged']
                assert 'Farm pillaged.' in page.locator('#action-result').inner_text()
                print(json.dumps({'feedbackMs':feedback_ms,'coloredRouteMs':colored_ms,'optimisticColorParity':True,'queuedPreviewParity':True,'threeSerialLegs':True,'queuedRollback':True,'fireAndPillagePendingRollback':True,'competingTabReconciled':True,'delayedSendMs':5000,'currentTiles':page.locator('.planned-now').count(),'futureTiles':page.locator('.planned-later').count(),'staleRejected':True,'reconnect':True,'preservedMapNodes':True}),flush=True)
                for b in browsers:b.close()
        finally:
            server.terminate();server.wait(timeout=15)
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=5279)
    run(parser.parse_args().port)
