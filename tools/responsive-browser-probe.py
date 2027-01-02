"""Responsive fit, manual zoom, pan and weather in actual local rendered matches."""
import argparse, json, os, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
def run(port, output):
    output.mkdir(parents=True,exist_ok=True)
    env={**os.environ,'PORT':str(port),'GENERALS_MAX_MAP_SIZE':'large',
         'GENERALS_WIRE_PACKING':'1','GENERALS_MAX_FRAME_BYTES':'262144'}
    with (output/'server.log').open('w') as log:
        server=subprocess.Popen(['node','prototype/room/local-match-server.mjs'],cwd=ROOT,env=env,
                                stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            fixture=json.loads(server.stdout.readline())
            base=fixture['url'].rstrip('/')
            with sync_playwright() as p:
                options={'headless':True,'args':['--disable-gpu']}
                if os.getenv('CHROMIUM_PATH'):options['executable_path']=os.environ['CHROMIUM_PATH']
                browser=p.chromium.launch(**options)
                desktop_size={'width':1594,'height':970}
                mobile_size={'width':390,'height':844}
                def layout(page):
                    return page.evaluate("""() => {
                      const wrap=document.querySelector('#board-wrap'),board=document.querySelector('#board');
                      const first=board.firstElementChild.getBoundingClientRect(),last=board.lastElementChild.getBoundingClientRect();
                      return {viewport:innerWidth,bodyWidth:document.documentElement.scrollWidth,
                        wrapWidth:wrap.clientWidth,wrapHeight:wrap.clientHeight,
                        scrollWidth:wrap.scrollWidth,scrollHeight:wrap.scrollHeight,
                        scrollLeft:wrap.scrollLeft,scrollTop:wrap.scrollTop,
                        tileWidth:first.width,boardWidth:board.scrollWidth,lastX:last.right,
                        wrapRight:wrap.getBoundingClientRect().right,tiles:board.children.length,
                        weatherFont:parseInt(getComputedStyle(document.querySelector('.wind-glyph')).fontSize),
                        wind:document.querySelector('.wind-indicator').title,
                        mapZoom:document.querySelector('#zoom').value};
                    }""")
                def no_page_scroll(stats):assert stats['bodyWidth'] <= stats['viewport']+1,stats
                def wait_tile(page,width):
                    # String wait_for_function predicates require unsafe-eval;
                    # leave the actual game CSP intact and poll DOM geometry.
                    for _ in range(30):
                        if layout(page)['tileWidth']==width:return
                        time.sleep(.1)
                    raise AssertionError(layout(page))
                def desktop_fit(stats):
                    assert stats['scrollWidth'] <= stats['wrapWidth']+1,stats
                    assert stats['scrollHeight'] <= stats['wrapHeight']+1,stats
                    assert stats['lastX'] <= stats['wrapRight'],stats
                    assert stats['mapZoom']=='fit' and stats['tileWidth'] >= 24,stats
                    assert stats['weatherFont'] >= 22 and stats['wind'].startswith('Wind: '),stats
                    no_page_scroll(stats)
                for size,cols,rows in [('medium',33,19),('large',40,23)]:
                    desktop=browser.new_page(viewport=desktop_size)
                    mobile=browser.new_page(viewport=mobile_size,has_touch=True,is_mobile=True)
                    errors=[]
                    for pg in [desktop,mobile]:pg.on('pageerror',lambda error:errors.append(str(error)))
                    desktop.goto(base+'/game')
                    desktop.locator('#setup-key').fill(fixture['setupSecret'])
                    desktop.locator('#map-size').select_option(size)
                    desktop.locator('#create').click()
                    desktop.locator('#status[data-seq="0"]').wait_for(timeout=90000)
                    room=desktop.locator('#invite-room').inner_text()
                    token=desktop.locator('#invite-token').inner_text()
                    desktop.locator('#hide-invite').click()
                    mobile.goto(base+'/game')
                    mobile.locator('#room').fill(room);mobile.locator('#token').fill(token);mobile.locator('#connect').click()
                    mobile.locator('#status[data-seq="0"]').wait_for(timeout=90000)
                    initial=layout(desktop); touch_layout=layout(mobile)
                    assert initial['tiles']==touch_layout['tiles']==cols*rows
                    desktop_fit(initial);no_page_scroll(touch_layout)
                    assert touch_layout['scrollWidth'] > touch_layout['wrapWidth'] and touch_layout['scrollHeight'] > touch_layout['wrapHeight'],touch_layout
                    assert touch_layout['tileWidth'] >= 32,touch_layout
                    assert mobile.locator('.tile.selected').evaluate("b=>{const t=b.getBoundingClientRect(),r=document.querySelector('#board-wrap').getBoundingClientRect();return t.left>=r.left&&t.right<=r.right&&t.top>=r.top&&t.bottom<=r.bottom}"),touch_layout
                    # Fit screenshots show map plus controls, without invite/auth data.
                    desktop.locator('#game').screenshot(path=output/f'desktop-{size}-fit.png')
                    mobile.locator('#game').screenshot(path=output/f'mobile-{size}-fit.png')
                    # Native scroll canvas pans independently from page; select last
                    # tile after panning, then restore fit without changing state.
                    mobile.locator('#board-wrap').evaluate('(b)=>b.scrollTo(0,0)')
                    start_pan=layout(mobile)
                    assert start_pan['scrollTop']==start_pan['scrollLeft']==0,start_pan
                    mobile.locator('#board-wrap').evaluate('(b)=>b.scrollTo(b.scrollWidth,b.scrollHeight)')
                    panned=layout(mobile)
                    assert panned['scrollTop']>0 and panned['scrollLeft']>0,panned
                    mobile.locator(f'[data-x="{cols-1}"][data-y="{rows-1}"]').tap()
                    assert mobile.locator(f'[data-x="{cols-1}"][data-y="{rows-1}"]').evaluate("(b)=>b.classList.contains('inspected')")
                    desktop.locator('#zoom').select_option('48')
                    manual=layout(desktop)
                    assert manual['tileWidth']==48 and manual['scrollWidth']>manual['wrapWidth'],manual
                    no_page_scroll(manual)
                    desktop.locator('#zoom').select_option('fit')
                    desktop_fit(layout(desktop))
                    desktop.set_viewport_size({'width':1024,'height':768})
                    wait_tile(desktop,24)
                    narrow=layout(desktop);no_page_scroll(narrow)
                    assert narrow['scrollWidth']>narrow['wrapWidth'],narrow
                    desktop.set_viewport_size(desktop_size)
                    wait_tile(desktop,initial['tileWidth'])
                    desktop_fit(layout(desktop))
                    assert desktop.locator('#status').get_attribute('data-seq')==mobile.locator('#status').get_attribute('data-seq')=='0'
                    assert not errors,errors
                    print(json.dumps({'size':size,'desktopFit':initial,'mobileFit':touch_layout,'mobilePan':panned,'manualZoom':manual,'narrowFit':narrow,'errors':errors}),flush=True)
                    desktop.close();mobile.close()
                browser.close()
        finally:
            server.terminate(); server.wait(timeout=15)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=5161)
    parser.add_argument('--output',type=Path,default=Path('/tmp/generals-responsive'))
    args=parser.parse_args();run(args.port,args.output)
