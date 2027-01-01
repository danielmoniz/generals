"""Local visual layering probe for legacy overlapping queued route."""
import argparse, json, os, runpy, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
base=runpy.run_path(str(ROOT/'tools/browser-sync-probe.py'));wait_http=base['wait_http']
def main(port,output):
  output.mkdir(parents=True,exist_ok=True)
  with (output/'server.log').open('w') as log:
    server=subprocess.Popen(['node','tools/seeded-browser-server.js'],cwd=ROOT,env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':'42'},stdout=log,stderr=subprocess.STDOUT)
    browsers=[]
    try:
      url=f'http://127.0.0.1:{port}/';wait_http(url)
      with sync_playwright() as p:
        opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
        if os.getenv('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
        browsers=[p.chromium.launch(**opts) for _ in range(2)]
        pages=[b.new_page() for b in browsers];a,b=pages
        errs=[]
        for i,page in enumerate(pages):
          page.on('pageerror',lambda error,i=i:errs.append((i,str(error))))
          page.on('dialog',lambda dialog:dialog.accept())
          page.goto(url);page.wait_for_function("socket.connected && $('#online-users li').length > 0")
          page.locator('#username').fill('LayerProbe'+str(i));page.locator('form.change-name button').click()
          page.wait_for_function(f"my_username==='LayerProbe{i}'")
        a.wait_for_function("$('#online-users li').length===2")
        a.locator('li.user[username=LayerProbe1]').click()
        a.wait_for_function("window.game_type==='online' && $('#options').is(':visible')")
        b.wait_for_function("window.game_type==='online' && $('#options-waiting').is(':visible')")
        a.click('input[name=map_size][value=tiny]');a.click('#start-game')
        for page in pages:page.wait_for_function("Game.played_already",timeout=20000)
        a.locator('#next-turn').click();a.wait_for_function('Game.turn_count===0')
        unit=a.evaluate('PlayerAPI.observe(0).own[0]')
        uid=unit['id']
        a.evaluate(f"Game.select(Units.getUnitById('{uid}',0))")
        def click_tile(x,y,queue=False):
          bounds=a.locator('#stage').bounding_box();tile=a.evaluate('Game.map_grid.tile');title=a.evaluate('Game.board_title.height')
          if queue:a.keyboard.down('Shift')
          a.mouse.click(bounds['x']+(x+.5)*tile['width'],bounds['y']+title+(y+.5)*tile['height'],button='right')
          if queue:a.keyboard.up('Shift')
        click_tile(12,3);click_tile(14,4,True)
        result=a.evaluate(r'''uid=>{
          const first=Units.getUnitById(uid,0),route=first.movement_path.map(([m,h])=>({
            at:m.at(),dim:{z:m.z,alpha:m.alpha,visible:m.visible,green:m.has('spr_green'),yellow:m.has('spr_yellow')},
            highlighted:{z:h.z,alpha:h.alpha,visible:h.visible,green:h.has('spr_green'),yellow:h.has('spr_yellow')}
          }));
          const selectedRoute=route.map(r=>r.highlighted);
          const others=Units.getFriendlyUnits(0).filter(u=>u.id!==uid);
          for(const u of others){
            Game.select(u);
            const reach=Game.visible_possible_moves.filter(m=>m.visible).map(m=>({at:m.at(),z:m.z,alpha:m.alpha}));
            const overlaps=first.movement_path.map(([m,h])=>({
              at:m.at(),dim:{z:m.z,alpha:m.alpha,visible:m.visible,green:m.has('spr_green'),yellow:m.has('spr_yellow')},
              highlighted:{z:h.z,alpha:h.alpha,visible:h.visible}
            })).flatMap(r=>reach.filter(p=>p.at.x===r.at.x&&p.at.y===r.at.y).map(p=>({...r,reach:p})));
            if(overlaps.some(r=>r.dim.green))return {route,other:u.id,overlaps,selectedRoute,selected:Game.selected.id};
          }
          return {route,overlaps:[]};
        }''',uid)
        assert result['overlaps'],result
        assert any(r['highlighted']['green'] and r['highlighted']['visible'] for r in result['route'])
        assert any(r['highlighted']['yellow'] and r['highlighted']['visible'] for r in result['route'])
        assert all(r['dim']['z']<r['reach']['z']<r['highlighted']['z'] for r in result['overlaps']),result['overlaps']
        assert all(r['dim']['visible'] and not r['highlighted']['visible'] for r in result['overlaps'])
        assert not errs,errs
        (output/'legacy-layer.json').write_text(json.dumps(result,indent=2))
        a.screenshot(path=str(output/'legacy-overlap.png'))
        unique={(r['at']['x'],r['at']['y']) for r in result['overlaps']}
        print(json.dumps({'other':result['other'],'overlappingTiles':len(unique),'routeLength':len(result['route']),'layerOrder':[result['overlaps'][0][k]['z'] for k in ['dim','reach','highlighted']],'errors':errs}),flush=True)
    finally:
      for browser in browsers:
        try:browser.close()
        except:pass
      server.terminate();server.wait(timeout=8)
if __name__=='__main__':
  parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=5087);parser.add_argument('--output',type=Path,default=Path('/tmp/generals-layer-probe'))
  args=parser.parse_args();main(args.port,args.output)
