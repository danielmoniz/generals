"""Exercise the authoritative rendered UI in two isolated Chromium processes.

Decisions use only the private view delivered to each browser. Commands are
made through visible unit cards, map tiles and buttons, never injected via WS.
"""
import argparse,base64,json,os,subprocess,time
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
def move_for(view,unit):
    moves=[a for a in view['actions'] if a['kind']=='move' and a['unitId']==unit['id']]
    if not moves:return None
    return min(moves,key=lambda a:(abs(a['target']['x']-view['size']['width']/2),
      abs(a['target']['y']-view['size']['height']/2),a['target']['x'],a['target']['y']))
def run(seed,port,fire,screenshots=None,dynamic=False,planning=False,admin=False,feedback=False):
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':str(seed),'GENERALS_TEST_FIRE':str(fire).lower()}
    with open(f'/tmp/generals-rendered-{port}.log','w') as log:
        server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            fixture=json.loads(server.stdout.readline());url=fixture['url'].rstrip('/')
            with sync_playwright() as p:
                launch={'headless':True,'args':['--no-sandbox','--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):launch['executable_path']=os.environ['CHROMIUM_PATH']
                browsers=[p.chromium.launch(**launch) for _ in range(2)]
                pages=[b.new_page(viewport={'width':1300,'height':850}) for b in browsers]
                if feedback:
                    for page in pages:page.add_init_script('(() => {\n const send=WebSocket.prototype.send;\n window.actionDelay=0;window.rejectNext=false;window.orderSends=0;\n WebSocket.prototype.send=function(data){\n   const msg=JSON.parse(data),socket=this;window.orderSends++;\n   if(window.rejectNext){window.rejectNext=false;msg.seq--;}\n   const transmit=()=>{if(socket.readyState===1)send.call(socket,JSON.stringify(msg));};\n   if(window.actionDelay)setTimeout(transmit,window.actionDelay);else transmit();\n };\n})()')
                errors=[];assets=set();sprite_requests=[]
                for page in pages:
                    page.on('pageerror',lambda e:errors.append(str(e)))
                    page.on('console',lambda e:errors.append(e.text) if e.type=='error' else None)
                    page.on('response',lambda r:assets.add(r.url) if '/game-assets/' in r.url and r.status==200 else errors.append(str(r.status)+' '+r.url) if r.status>=400 else None)
                    page.on('dialog',lambda d:d.accept())
                    page.on('request',lambda r:sprite_requests.append(r.url) if '/game-assets/assets/unit_sprites/' in r.url else None)
                def frame(page):
                    page.locator('#status[data-seq]').wait_for()
                    return page.evaluate('window.generalsFrame')
                room='local';tokens=fixture['tokens']
                if dynamic:
                    page=pages[0];page.goto(url+'/game')
                    page.locator('#setup-key').fill(fixture['setupSecret'])
                    page.locator('#map-size').select_option('miniature')
                    page.locator('#faction0').select_option('aztecs');page.locator('#faction1').select_option('carthage')
                    page.locator('#create-form details summary').click()
                    page.locator('[data-option="city_based_supply"]').check()
                    page.locator('#create').click()
                    page.locator('#status[data-seq]').wait_for()
                    room=page.locator('#invite-room').inner_text();tokens=[page.locator('#token').input_value(),page.locator('#invite-token').inner_text()]
                    assert tokens[0]!=tokens[1] and room!='local'
                    assert page.locator('#own-invite-token').inner_text()==tokens[0]
                    assert page.locator('#copy-invite').is_visible() and page.locator('#copy-own-invite').is_visible()
                    page.locator('#hide-invite').click()
                    assert not page.locator('#own-invite-token').inner_text() and not page.locator('#invite-token').inner_text()
                    initial=frame(page)
                    assert initial['view']['factions']==['aztecs','carthage']
                    assert initial['view']['overlays']['citySupplyEnabled']
                    page.locator('#overlay-sight').check()
                    page.locator('#overlay-supply').check()
                    page.locator('#overlay-units').uncheck();assert page.locator('.unit-sprite').count()==0
                    page.locator('#overlay-units').check();assert page.locator('.unit-sprite').count()>0
                    # Unit art is part of the authenticated client module,
                    # not a request for every map/roster redraw. Simulate a
                    # flaky or denied asset endpoint; visible sprites still load.
                    jaguar='**/assets/unit_sprites/jaguar_warrior_aztecs.png'
                    broken=page.locator('.unit-sprite[data-sprite$="jaguar_warrior_aztecs.png"]')
                    assert broken.count()>0
                    broken.first.evaluate("e=>e.decode()")
                    assert broken.first.evaluate("e=>e.naturalWidth")==32
                    before_errors=len(errors);requests=[]
                    page.route(jaguar,lambda route:(requests.append(route.request.url),route.abort('failed')))
                    page.locator('#overlay-units').uncheck()
                    page.locator('#overlay-units').check()
                    broken.first.evaluate("e=>e.decode()")
                    assert broken.first.get_attribute('alt')=='' and broken.first.is_visible()
                    assert 'Jaguar Warrior' in page.locator('#units').inner_text()
                    assert not requests and len(errors)==before_errors,errors
                    assert not page.locator('.unit-sprite.sprite-unavailable + .unit-fallback').count()
                    page.unroute(jaguar)
                def connect(side):
                    page=pages[side];page.goto(url+'/game')
                    page.locator('#room').fill(room);page.locator('#token').fill(tokens[side]);page.locator('#connect').click()
                    return frame(page)
                frames=[initial if dynamic else connect(0),connect(1)];seq=0;fires=0;private=0
                if screenshots:
                    screenshots.mkdir(parents=True,exist_ok=True)
                    pages[0].locator('#game').screenshot(path=screenshots/f'{"dynamic" if dynamic else "fire" if fire else "no-fire"}-initial.png')
                battle_markers=0;retreat_edges=0;mixed_stacks=0;checked_sprite_pixels=set()
                def verify():
                    nonlocal private,battle_markers,retreat_edges,mixed_stacks
                    for side,f in enumerate(frames):
                        assert f['type']=='state' and f['seq']==seq
                        view=f['view'];assert view['side']==side
                        assert all(u['side']==side for u in view['own'])
                        assert all(u['side']!=side and 'plannedPath' not in u and 'supply' not in u for u in view['enemies'])
                        # Exact rendered occupancy, both sides: no stale marker
                        # at vacated locations and no hidden-enemy artwork.
                        expected={}
                        for army in view['own']+view['enemies']:
                            at=army['at'];key=f"{at['x']},{at['y']}"
                            assert army['side']==side or view['terrain'][at['x']][at['y']]['visible']
                            expected.setdefault(key,[]).append(army)
                        actual=pages[side].locator('.tile:has(.unit-sprite)').evaluate_all(
                            "async tiles=>{await Promise.all(tiles.map(t=>t.querySelector('img').decode()));return tiles.map(t=>({key:t.dataset.x+','+t.dataset.y,sprite:t.querySelector('img').dataset.sprite,width:t.querySelector('img').naturalWidth,fallback:t.querySelector('img').classList.contains('sprite-unavailable')}));}")
                        assert set(expected)=={x['key'] for x in actual}
                        for x in actual:
                            allowed={'assets/unit_sprites/'+a['sprite'].removeprefix('spr_')+'.png' for a in expected[x['key']]}
                            assert x['sprite'] in allowed and x['width']>0 and not x['fallback'],x
                            sprite=x['sprite']
                            if (side,sprite) not in checked_sprite_pixels:
                                original=base64.b64encode((ROOT/'public'/sprite).read_bytes()).decode('ascii')
                                actualSprite=pages[side].locator(f'.unit-sprite[data-sprite="{sprite}"]').first
                                assert actualSprite.get_attribute('src')=='data:image/png;base64,'+original
                                assert actualSprite.evaluate("""async (img, b64)=>{
                                  const png=new Blob([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],{type:'image/png'});
                                  const bitmap=await createImageBitmap(png);
                                  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
                                  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
                                  const expected=ctx.getImageData(0,0,canvas.width,canvas.height).data;
                                  ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0);
                                  const actual=ctx.getImageData(0,0,canvas.width,canvas.height).data;
                                  bitmap.close();return expected.some(v=>v!==0)&&expected.every((v,i)=>v===actual[i]);
                                }""",original)
                                checked_sprite_pixels.add((side,sprite))
                        for army in view['own']+view['enemies']:
                            if not army['battle']:continue
                            tile=pages[side].locator(f'.tile[data-x="{army["at"]["x"]}"][data-y="{army["at"]["y"]}"]')
                            if tile.locator('.unit-sprite').count():
                                marker=tile.locator('.battle-marker');assert marker.count()==1
                                assert marker.evaluate("e=>e.getBoundingClientRect().width < e.parentElement.getBoundingClientRect().width/2")
                                assert 'Battle in progress' in tile.get_attribute('aria-label')
                                battle_markers+=1
                            if any(e['at']==army['at'] for e in view['own']) and any(e['at']==army['at'] for e in view['enemies']):
                                # Two visible sides must not be shown as one
                                # selected-side army count.
                                for color in [0,1]:
                                    count=sum(e['at']==army['at'] and e['side']==color for e in view['own']+view['enemies'])
                                    assert tile.locator(f'.unit-badge.mixed.side-{color}').inner_text()==str(count)
                                mixed_stacks+=1
                        o=view['overlays']
                        if pages[side].locator('#overlay-retreat').is_checked():
                            expected={'top':'bottom','bottom':'top','left':'right','right':'left'}
                            for r in o['retreatBlocks']:
                                direction=r['direction'];edge=expected[direction]
                                tile=pages[side].locator(f'.tile[data-x="{r["at"]["x"]}"][data-y="{r["at"]["y"]}"]')
                                marker=tile.locator(f'.retreat-block[data-direction="{direction}"]')
                                assert marker.count()==1 and marker.is_visible()
                                actual=marker.evaluate(f"e=>getComputedStyle(e).getPropertyValue('border-{edge}-style')")
                                assert actual=='double',actual
                                retreat_edges+=1
                            assert pages[side].locator('.retreat-block').count()==len(o['retreatBlocks'])
                        assert all(view['terrain'][a['at']['x']][a['at']['y']]['visible'] for a in o['enemyMoves']+o['retreatBlocks'])
                        assert all(view['terrain'][p['x']][p['y']]['visible'] for p in o['supplyReach'])
                        if view['turn']!=side and view['winner'] is None:
                            assert not view['actions'] and not view['enemies'] and not o['enemyMoves'] and not o['retreatBlocks'] and not o['supplyReach'];private+=1
                    assert not errors,errors
                def act(side,command,right=False):
                    nonlocal frames,seq
                    page=pages[side]
                    if command['kind']=='endTurn':page.locator('#end-turn').click()
                    else:
                        page.locator('[data-unit="'+command['unitId']+'"]').click()
                        if command['kind']=='move':
                            target=command['target'];tile=page.locator(f'[data-x="{target["x"]}"][data-y="{target["y"]}"]')
                            tile.click(button='right' if right else 'left')
                            if not right:page.locator('#move-here').click()
                        else:page.locator('[data-action="'+command['action']+'"]').click()
                    seq+=1
                    for page in pages:page.locator(f'#status[data-seq="{seq}"]').wait_for()
                    frames=[page.evaluate('window.generalsFrame') for page in pages];verify()
                def verify_army_stats(page,view):
                    # Verify visible values follow the actual selected own army
                    # rather than stale UI or a separately maintained catalog.
                    for unit in view['own'][:3]:
                        page.locator(f'[data-unit="{unit["id"]}"]').click()
                        stats=unit['armyStats']
                        for key in ['attack','defense','sightRadius','pillagePerActive','supplyPerTroop','supplyUsePerTurn']:
                            node=page.locator(f'#selected-info [data-stat="{key}"]')
                            assert node.count()==1 and node.is_visible()
                            label=node.inner_text().split(': ',1)[1]
                            assert float(label.replace(',',''))==stats[key],(key,label,stats[key])
                        mood=page.locator('#selected-info [data-stat="mood"]')
                        assert mood.count()==int(stats['mood'] is not None)
                        if stats['mood']:
                            assert stats['mood']['status'] in mood.inner_text()
                            assert all(reason in mood.inner_text() for reason in stats['mood']['reasons'])
                        abilities=page.locator('#selected-info [data-stat="specialAbilities"]')
                        assert abilities.count()==int(bool(stats['specialAbilities']))
                        if stats['specialAbilities']:
                            assert all(name.lower() in abilities.inner_text().lower() for name in stats['specialAbilities'])
                    assert all('armyStats' not in enemy for enemy in view['enemies'])
                for page,current in zip(pages,frames):verify_army_stats(page,current['view'])
                verify();t0=time.monotonic()
                if admin:
                    p0,p1=pages
                    p0.locator('#admin-panel summary').click()
                    def admin_action(action):
                        p0.locator('#admin-key').fill(fixture['setupSecret'])
                        p0.locator('#admin-room').fill(room)
                        p0.locator('#admin-side').select_option('1')
                        p0.locator('#'+action).click()
                        result='delete' if action=='delete-room' else action
                        p0.locator(f'#admin-result[data-result="{result}"]').wait_for()
                    original_token=tokens[1];original_frame=frames[1]
                    admin_action('rotate')
                    replacement=p0.locator('#invite-token').inner_text();assert replacement!=original_token
                    p1.locator('#join-form').wait_for();tokens[1]=replacement;frames[1]=connect(1)
                    assert frames[1]==original_frame
                    admin_action('revoke');p1.locator('#join-form').wait_for()
                    admin_action('rotate')
                    tokens[1]=p0.locator('#invite-token').inner_text();assert tokens[1]!=replacement
                    frames[1]=connect(1);assert frames[1]==original_frame
                    verify()

                if planning:
                    # Historical right-click controls, including queued plans and inactive concession.
                    page=pages[0];unit=frames[0]['view']['own'][0];uid=unit['id']
                    page.locator('[data-unit="'+uid+'"]').click()
                    def path():
                        return next(u['plannedPath'] for u in frames[0]['view']['own'] if u['id']==uid)
                    def click(x,y,queue=False):
                        nonlocal frames,seq
                        page.locator(f'[data-x="{x}"][data-y="{y}"]').click(button='right',modifiers=['Shift'] if queue else [])
                        seq+=1
                        for p in pages:p.locator(f'#status[data-seq="{seq}"]').wait_for()
                        frames=[p.evaluate('window.generalsFrame') for p in pages];verify()
                    click(12,3);prefix=path();assert len(prefix)>unit['maxMovement']
                    click(14,4,True);assert path()[:len(prefix)]==prefix and len(path())>len(prefix)
                    # Immediate reach and later planned destinations are separate
                    # rendered marks, and prior units' routes never mask another's reach.
                    immediate=page.locator('.tile.planned.legal')
                    later=page.locator('.tile.planned:not(.legal)')
                    assert immediate.count()>0 and later.count()>0
                    assert immediate.first.evaluate("e=>getComputedStyle(e,'::after').borderTopStyle")=='solid'
                    assert immediate.first.evaluate("e=>getComputedStyle(e,'::before').backgroundColor")!='rgba(0, 0, 0, 0)'
                    assert later.first.evaluate("e=>e.getAttribute('aria-label').includes('reachable this turn')")==False
                    route={(p['x'],p['y']) for p in path()}
                    for other in frames[0]['view']['own'][1:]:
                        reachable={(a['target']['x'],a['target']['y']) for a in frames[0]['view']['actions']
                                   if a['kind']=='move' and a['unitId']==other['id']}
                        overlap=route & reachable
                        if overlap:break
                    assert overlap and not other['plannedPath']
                    page.locator('[data-unit="'+other['id']+'"]').click()
                    assert page.locator('.tile.planned').count()==0
                    for x,y in overlap:assert page.locator(f'.tile.legal[data-x="{x}"][data-y="{y}"]').count()==1
                    page.locator('[data-unit="'+uid+'"]').click()
                    click(unit['at']['x'],unit['at']['y']);assert not path()
                    click(12,3);click(14,4,True)
                    act(0,{'kind':'endTurn'})
                    page.locator('#surrender').click();seq+=1
                    for p in pages:p.locator(f'#status[data-seq="{seq}"]').wait_for()
                    frames=[p.evaluate('window.generalsFrame') for p in pages];verify()
                    assert [f['view']['winner'] for f in frames]==[1,1]
                    print(json.dumps({'planningUI':True,'accepted':seq,'initialPathLength':len(prefix),'winner':1,'errors':errors}),flush=True)
                    for b in browsers:b.close()
                    return
                if feedback:
                    # Seed 7 uses original legal centreward moves; first sack is
                    # a partial town depletion. Exercise actual server and UI.
                    for turn in range(8):
                        side=frames[0]['view']['turn'];view=frames[side]['view'];page=pages[side]
                        sack=next((a for a in view['actions'] if a['kind']=='unitAction' and a['action']=='sack'),None)
                        if sack:
                            unit=next(u for u in view['own'] if u['id']==sack['unitId']);x,y=unit['at']['x'],unit['at']['y']
                            before=view['terrain'][x][y]['supply']
                            page.locator('[data-unit="'+unit['id']+'"]').click()
                            page.locator('#plan-mode').click()
                            page.locator(f'.tile[data-x="{x}"][data-y="{y}"]').click()
                            page.locator('#plan-mode').click()
                            assert 'Settlement supply stores:' in page.locator('#tile-info').inner_text()
                            old_frame=frames[side]
                            marker=page.locator(f'.tile[data-x="{x}"][data-y="{y}"] .pending-effect[data-action="sack"]')
                            page.evaluate("window.actionDelay=1200;window.rejectNext=true")
                            page.locator('[data-action="sack"]').click()
                            assert marker.count()==1 and marker.locator('.tile-art').count()==0
                            assert page.evaluate('window.generalsFrame')==old_frame
                            assert 'Sacking settlement — awaiting server' in page.locator('#action-result').inner_text()
                            assert pages[1-side].locator('.pending-effect').count()==0
                            page.locator('#error').filter(has_text='The match changed').wait_for(timeout=90000)
                            assert marker.count()==0 and page.evaluate('window.generalsFrame')==old_frame
                            assert page.locator('#action-result').inner_text()==''
                            # Reconnect drops a locally pending sack; the
                            # delayed old socket cannot transmit after close.
                            page.evaluate("window.actionDelay=5000")
                            page.locator('[data-action="sack"]').click();assert marker.count()==1
                            page.locator('#disconnect').click();page.locator('#join-form').wait_for()
                            frames[side]=connect(side);assert frames[side]==old_frame
                            assert marker.count()==0;verify()
                            # Successful retry still reports observed stores
                            # only after the authoritative action receipt.
                            page.evaluate("window.actionDelay=1200")
                            page.locator('[data-unit="'+unit['id']+'"]').click()
                            page.locator('[data-action="sack"]').click()
                            assert marker.count()==1 and page.evaluate('window.generalsFrame')==old_frame
                            sends=page.evaluate('window.orderSends');page.keyboard.press('s')
                            assert page.evaluate('window.orderSends')==sends
                            seq+=1
                            for q in pages:q.locator(f'#status[data-seq="{seq}"]').wait_for(timeout=90000)
                            frames=[q.evaluate('window.generalsFrame') for q in pages];verify()
                            assert marker.count()==0
                            after=frames[side]['view']['terrain'][x][y]
                            assert 0<after['supply']<before and not after['sacked']
                            summary=page.locator('#action-result').inner_text()
                            assert 'Sack:' in summary and 'Stores remain' in summary and 'Your army supply:' in summary,summary
                            page.locator(f'.tile[data-x="{x}"][data-y="{y}"]').click()
                            page.locator('[data-unit="'+unit['id']+'"]').click()
                            assert 'Settlement supply stores:' in page.locator('#tile-info').inner_text()
                            other=next(u for u in frames[side]['view']['own'] if u['id']!=unit['id'])
                            page.locator('[data-unit="'+other['id']+'"]').click()
                            assert page.locator('#action-result').inner_text()==''
                            page.locator('[data-unit="'+unit['id']+'"]').click()
                            assert page.locator('#action-result').inner_text()==summary
                            assert page.locator('#status').get_attribute('data-seq')==str(seq)
                            print(json.dumps({'sackUI':True,'pendingRejectionAndReconnect':True,'beforeStores':before,'afterStores':after['supply'],'sacked':after['sacked'],'accepted':seq,'errors':errors}),flush=True)
                            for b in browsers:b.close()
                            return
                        for unit in list(view['own']):
                            move=move_for(frames[side]['view'],unit)
                            if move:act(side,move,right=True)
                        act(side,{'kind':'endTurn'})
                    raise AssertionError('Expected a legal partial sack in seed 7')
                for turn in range(40):
                    if frames[0]['view']['winner'] is not None:break
                    side=frames[0]['view']['turn']
                    if fire and turn<2:
                        action=next((a for a in frames[side]['view']['actions'] if a['kind']=='unitAction' and a['action']=='start_fire'),None)
                        if action:
                            page=pages[side]
                            page.locator('[data-unit="'+action['unitId']+'"]').click()
                            # F must be the historical start-fire shortcut after selection,
                            # not require clicking the dedicated action button.
                            army=next(u for u in frames[side]['view']['own'] if u['id']==action['unitId'])
                            page.locator(f'.tile[data-x="{army["at"]["x"]}"][data-y="{army["at"]["y"]}"]').focus()
                            page.keyboard.press('f')
                            seq+=1
                            for q in pages:q.locator(f'#status[data-seq="{seq}"]').wait_for()
                            frames=[q.evaluate('window.generalsFrame') for q in pages];verify()
                            fires+=1
                    for i,unit in enumerate(frames[side]['view']['own']):
                        move=move_for(frames[side]['view'],unit)
                        if move:
                            on_friendly=any(u['at']==move['target'] for u in frames[side]['view']['own'])
                            act(side,move,right=(i%2==0 or on_friendly))
                    act(side,{'kind':'endTurn'})
                    if turn==2:
                        frames[1]=connect(1);verify()
                    if dynamic and turn==2:break # setup smoke; random scenario need not end here
                winners=[f['view']['winner'] for f in frames]
                if not dynamic:
                    assert winners[0] is not None and winners[0]==winners[1],winners
                    assert bool(fires)==fire
                    for side,page in enumerate(pages):
                        assert page.locator('#terminal-result').is_visible()
                        expected='Victory' if winners[0]==side else 'Defeat' if winners[0] in (0,1) else 'Draw'
                        assert expected in page.locator('#terminal-result').inner_text()
                        assert page.locator('#end-turn').is_disabled() and page.locator('#surrender').is_disabled()
                    assert battle_markers>0 and mixed_stacks>0 and retreat_edges>0,(battle_markers,mixed_stacks,retreat_edges)
                assert private and len(assets)>4,(private,len(assets))
                assert not sprite_requests,sprite_requests
                if screenshots:pages[0].locator('#game').screenshot(path=screenshots/f'{"dynamic" if dynamic else "fire" if fire else "no-fire"}-end.png')
                if admin:
                    admin_action('delete-room')
                    pages[0].locator('#join-form').wait_for();pages[1].locator('#join-form').wait_for()
                print(json.dumps({'seed':seed,'fire':fire,'dynamicSetup':dynamic,'adminLifecycle':admin,'winner':winners[0],'accepted':seq,'fires':fires,
                  'privateInactiveFrames':private,'mixedStacks':mixed_stacks,'retreatEdges':retreat_edges,'assetsLoaded':len(assets),'seconds':round(time.monotonic()-t0,2),'errors':errors}),flush=True)
                for b in browsers:b.close()
        finally:
            server.terminate();server.wait(timeout=15)
if __name__=='__main__':
    subprocess.run(['node','prototype/headless/build.cjs'],cwd=ROOT,check=True)
    subprocess.run(['node','prototype/room/build-assets.cjs'],cwd=ROOT,check=True)
    p=argparse.ArgumentParser();p.add_argument('--seed',type=int,default=42);p.add_argument('--port',type=int,default=5085)
    p.add_argument('--fire',choices=['yes','no','both'],default='both');p.add_argument('--screenshots',type=Path);p.add_argument('--dynamic',action='store_true');p.add_argument('--planning',action='store_true');p.add_argument('--admin',action='store_true');p.add_argument('--feedback',action='store_true')
    a=p.parse_args()
    if a.feedback:run(7,a.port,False,a.screenshots,feedback=True)
    elif a.planning:run(a.seed,a.port,True,a.screenshots,planning=True)
    elif a.dynamic or a.admin:run(a.seed,a.port,True,a.screenshots,True,admin=a.admin)
    else:
        for fire in [False,True]:
            if a.fire=='both' or fire==(a.fire=='yes'):run(a.seed,a.port,fire,a.screenshots)
