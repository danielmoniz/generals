Crafty.support = {setter:true, defineProperty:true};
  Crafty.init = function(){};
  Crafty.c('2D', {x:0, y:0, z:0, w:0, h:0, visible:true, alpha:1,
    init:function() { this.x=this.y=this.z=0; this.w=this.h=0;
      this.visible=true; this.alpha=1; }});
  Crafty.c('DOM', {css:function(){return this;}});
  Crafty.c('Canvas', {});
  Crafty.c('Mouse', {});
  Crafty.c('Collision', {});
  Crafty.c('Color', {color:function(c){ if(c===undefined)return this._color;this._color=c;return this;}});
  Crafty.c('HTML', {replace:function(){return this;}});
  Crafty.c('Text',{text:function(){return this;}, textColor:function(){return this;}, textFont:function(){return this;}});
  Crafty.c('Fourway',{fourway:function(){return this;}});
  Crafty.c('SpriteAnimation',{reel:function(){return this;},animate:function(){return this;}});
  Crafty.sprite = function(tile, file, map){ for (const name of Object.keys(map)) Crafty.c(name, {}); };
  Crafty.load = function(files, callback){ callback(); };
  var scenes = {};
  var activeScene;
  Crafty.scene = function(name, enter, exit){
    if(enter){scenes[name]={enter:enter,exit:exit};return;}
    // The legacy Victory scene is a presentation transition which destroys
    // all map entities. The authoritative model must keep its final board,
    // survivor information and fog-of-war for the terminal read-only view.
    if(name==='Victory')return;
    if(activeScene && scenes[activeScene].exit) scenes[activeScene].exit.call(Crafty());
    if(activeScene) Crafty('2D').destroy();
    activeScene=name;
    scenes[name].enter.call(Crafty());
  };
  // Each UI method here is presentation-only; missing rule methods must fail.
  var Output = {getVictoryHtml:function(){return '';}, next_turn_button_id:'#next-turn'};
  for (const name of [
    'clearAll','clearBattlesPanelSelect','clearCounts','clearEnemyUnitsPanel','clearMessage','clearUnitsPanelSelect',
    'colocate','createWeatherPanel','message','notYourMove','printLosses','printRetreat','printTerrain',
    'printTotalUnitsPresent','printUnitsPresent','selectBattles','selectUnits','setSideInfoPanel','setToolBar',
    'setVictoryBar','updateNextTurnButton','updateStatusBar','updateUnitDisplay','updateUnitInfo',
    'updateUnitInfoPanel','updateUnitsPanel','updateVictoryBar','updateWeather'
  ]) Output[name] = function(){};
  // Output.printBattles normally also clears presentation bookkeeping. Keep
  // that existing behavior while omitting HTML and decorative retreat blocks.
  Output.printBattles = function(){
    for (const battle of Crafty('Battle').get()) {
      // The original renderer consumed these updates before clearing them.
      // Retain the same bounded presentation report for each authenticated
      // viewer; never retain entities or expose this raw list to a client.
      battle.report_updates=(battle.unit_updates||[]).slice(-20).map(u=>({side:u.side,name:u.name,event:u.event,
        alive:u.alive,quantity:u.quantity,active:u.active,injured:u.injured}));
      battle.printed();
    }
    Game.finished_battles = [];
  };
  var UI = {startGame:function(){},gameStarted:function(){},gameInProgress:function(){},gameVictory:function(){}};
  var Menus = {buildMenus:function(){}};
  var GameActions = {endGame:function(){}};
  var socket;
  var $text_css = {};
  var $ = function(){return {val:function(){return 'Start Turn';}};};
  $.extend = Object.assign;
