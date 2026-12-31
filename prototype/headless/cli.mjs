#!/usr/bin/env node
// Developer-only text entry point. For untrusted multiplayer, use the
// authenticated authoritative room instead: this local process trusts the
// caller's explicit side selector, but never returns combined private views.
import readline from 'node:readline';
import {parseArgs} from 'node:util';
import {createMatch} from './generated.mjs';
import {playTurn} from './selfplay.mjs';

const {values}=parseArgs({options:{
  seed:{type:'string',default:'42'},
  options:{type:'string',default:'{}'},
  selfplay:{type:'boolean',default:false},
  turns:{type:'string',default:'40'},
}});
const seed=Number(values.seed), options=JSON.parse(values.options);
const match=createMatch(seed,options);
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
if(values.selfplay){
  const turns=Number(values.turns);
  if(!Number.isInteger(turns)||turns<1||turns>1000)throw Error('invalid-turn-cap');
  const start=performance.now();
  for(let turn=0;turn<turns;turn++){
    const side=turn%2;
    const view=match.observe(side);
    if(view.winner!==null)break;
    playTurn(match,side,turn<2);
    const result=match.observe(side);
    send({turn:turn+1,winner:result.winner,will:result.will});
    if(result.winner!==null)break;
  }
  send({result:'finished',winner:match.observe(0).winner,elapsedMs:Math.round(performance.now()-start),acceptedActions:match.log.length});
} else {
  const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  for await (const line of input) {
    if (!line.trim()) continue;
    try {
      const request=JSON.parse(line);
      if(!request||typeof request!=='object'||Array.isArray(request))throw Error('invalid-request');
      const keys=Object.keys(request).sort().join(',');
      if(request.op==='observe'&&keys==='op,side') {
        send({ok:true,view:match.observe(request.side)});
      } else if(request.op==='perform'&&keys==='command,op,side') {
        match.perform(request.side,request.command);
        send({ok:true,accepted:true,view:match.observe(request.side)});
      } else throw Error('invalid-request');
    } catch(error) {
      send({ok:false,error:error instanceof SyntaxError?'invalid-json':error.message});
    }
  }
}
