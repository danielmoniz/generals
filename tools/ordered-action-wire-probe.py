"""Regression for the historic fire-sync failure: legacy wire order must be chronological.

Runs two real browser clients against the locally seeded relay twice. The
negative control changes only the receiving client's action order, restoring
the historical unit-ID grouping. No server or game-rule mutation.
"""
import argparse, json, os, runpy, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
base=runpy.run_path(str(ROOT/'tools/browser-sync-probe.py'))
PROBE,wait_http,same=base['PROBE'],base['wait_http'],base['same']
WIRE=r'''(sortReceiver) => {
  const sent=[],received=[],applied=[];
  const copy=value=>JSON.parse(JSON.stringify(value));
  const save=Game.saveOnline,load=Game.loadOnline,perform=Action.perform;
  let applying=false;
  Game.saveOnline=function(){
    const payload=save.apply(this,arguments);
    sent.push(copy(payload));
    return payload;
  };
  Game.loadOnline=function(payload){
    received.push(copy(payload));
    let delivered=payload;
    // Negative control only: the historical bug reconstructed actions in
    // unit-ID order rather than the actual cross-unit chronology.
    if(sortReceiver&&payload.actions?.length){
      delivered=copy(payload);
      delivered.actions.sort((a,b)=>a.unit_id.localeCompare(b.unit_id));
    }
    applying=true;
    try{return load.call(this,delivered)}finally{applying=false}
  };
  Action.perform=function(kind,...args){
    if(applying&&kind==='unit_action')applied.push({unit_id:args[0].id,action:args[1]});
    return perform.call(this,kind,...args);
  };
  window.__wireProbe={sent,received,applied};
}'''
SELECT=r'''() => {
  const result=[];
  // Use only legal actions on the active player's own units. Descending
  // order deliberately differs from the old ID-grouped serialization.
  const units=Units.getFriendlyUnits(Game.player).filter(u=>u.alive)
    .sort((a,b)=>b.id.localeCompare(a.id));
  for(const u of units){
    if(u.getActionChoices().includes('start_fire')){
      Action.perform('unit_action',u,'start_fire');
      result.push({unit_id:u.id,action:'start_fire',at:u.at()});
    }
  }
  return result;
}'''
def run(playwright,port,negative,output):
    env={**os.environ,'PORT':str(port),'GENERALS_TEST_SEED':'42','GENERALS_TEST_RELAY_DELAY_MS':'100'}
    with (output/('sorted-server.log' if negative else 'chronological-server.log')).open('w') as log:
        server=subprocess.Popen(['node','tools/seeded-browser-server.js'],cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT)
        browsers=[]; pages=[]; errs=[]
        try:
            url=f'http://127.0.0.1:{port}/';wait_http(url)
            opts={'headless':True,'args':['--no-sandbox','--no-zygote','--single-process','--disable-gpu']}
            if os.getenv('CHROMIUM_PATH'):opts['executable_path']=os.environ['CHROMIUM_PATH']
            for i in range(2):
                browser=playwright.chromium.launch(**opts);browsers.append(browser)
                page=browser.new_page();pages.append(page)
                page.on('pageerror',lambda error,i=i:errs.append((i,str(error))))
                page.on('dialog',lambda dialog:dialog.accept())
                page.goto(url)
                page.wait_for_function("socket.connected && $('#online-users li').length > 0")
                page.locator('#username').fill('OrderProbe'+str(i));page.locator('form.change-name button').click()
                page.wait_for_function(f"my_username==='OrderProbe{i}'")
            pages[0].wait_for_function("$('#online-users li').length===2")
            pages[0].locator('li.user[username=OrderProbe1]').click()
            pages[0].wait_for_function("window.game_type==='online' && $('#options').is(':visible')")
            pages[1].wait_for_function("window.game_type==='online' && $('#options-waiting').is(':visible')")
            pages[0].click('input[name=map_size][value=tiny]')
            pages[0].locator('input[name=fire]').set_checked(True)
            pages[0].click('#start-game')
            for i,p in enumerate(pages):
                p.wait_for_function("Game.played_already",timeout=20000)
                p.evaluate(PROBE);p.evaluate(WIRE,negative and i==1)
            same('initial',*[p.evaluate("window.__syncProbe.snapshot()") for p in pages])
            pages[0].locator('#next-turn').click();pages[0].wait_for_function("Game.turn_count===0")
            chosen=pages[0].evaluate(SELECT);assert len(chosen)>=2,chosen
            chronological=[{'unit_id':a['unit_id'],'action':a['action']} for a in chosen]
            sorted_actions=sorted(chronological,key=lambda a:a['unit_id'])
            assert chronological!=sorted_actions,chosen
            for turn in range(3):
                side=turn%2;active=pages[side]
                active.wait_for_function(f"Game.turn_count==={turn}")
                active.locator('#next-turn').click()
                for page in pages:page.wait_for_function(f"Game.turn_count==={turn+1}",timeout=20000)
                if errs:raise RuntimeError(str(errs))
            wire=[p.evaluate("window.__wireProbe") for p in pages]
            # Ignore any synthetic kickoff payload; find the turn that
            # actually contains our reverse-ID ignition list.
            sent=next(p for p in wire[0]['sent'] if p.get('actions')==chronological)
            received=next(p for p in wire[1]['received'] if p.get('actions')==chronological)
            same('actual serialized turn and received payload',sent,received)
            assert wire[1]['applied']==(sorted_actions if negative else chronological),wire[1]['applied']
            traces=[p.evaluate("window.__syncProbe.trace") for p in pages]
            if not negative:same('chronological half-turns incl fire/RNG draws',*traces)
            # A sorted negative control must visibly diverge in fire/terrain,
            # not just differ in the action list or diagnostic metadata.
            differences=[]
            for i,(a,b) in enumerate(zip(*traces)):
                sa,sb=a['state'],b['state']
                af=[(x,y) for x,row in enumerate(sa['terrain']) for y,t in enumerate(row) if t['fire'] or t['burned']]
                bf=[(x,y) for x,row in enumerate(sb['terrain']) for y,t in enumerate(row) if t['fire'] or t['burned']]
                if af!=bf or sa['fires']!=sb['fires']:
                    differences.append({'traceIndex':i,'turn':sa['turn'],'senderFireTiles':af,'receiverFireTiles':bf,
                                        'senderRng':sa['rng'],'receiverRng':sb['rng'],'senderFireEntities':sa['fires'],'receiverFireEntities':sb['fires']})
            assert bool(differences)==negative,('expected fire-state divergence only in negative control',differences)
            result={'negativeControl':negative,'chosen':chosen,'wire':wire,'checkpoints':len(traces[0]),'fireDifferences':differences,'drawTotals':[t[-1]['state']['rng'] for t in traces]}
            (output/('sorted.json' if negative else 'chronological.json')).write_text(json.dumps(result,indent=2))
            print(('sorted negative control' if negative else 'chronological')+f": {len(chosen)} reverse-ID ignitions; {len(traces[0])} checkpoints; fire differences={len(differences)}; RNG totals={result['drawTotals']}",flush=True)
            return result
        finally:
            for browser in browsers:browser.close()
            server.terminate();server.wait(timeout=8)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=5086);parser.add_argument('--output',type=Path,default=Path('/tmp/generals-order-wire'))
    args=parser.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        correct=run(p,args.port,False,args.output)
        broken=run(p,args.port,True,args.output)
        assert correct['chosen']==broken['chosen'],(correct['chosen'],broken['chosen'])
