const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

describe('Victory terminal result',function(){
  it('distinguishes mutual collapse from an ongoing match and a side win',function(){
    const context=vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/src/victory.js'),'utf8'),context);
    const v=context.Victory;v.updateWillToFight=()=>{};v.ratio_to_win=3;
    v.will_to_fight=[50,50];assert.equal(v.checkVictoryConditions(),false);
    v.will_to_fight=[0,44];assert.equal(v.checkVictoryConditions(),1);
    v.will_to_fight=[44,0];assert.equal(v.checkVictoryConditions(),0);
    v.will_to_fight=[0,0];assert.equal(v.checkVictoryConditions(),'draw');
  });
});
