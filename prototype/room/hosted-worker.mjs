// Dedicated hosted entry only: never deploy generals-worker.mjs directly.
import worker,{GeneralsRoom} from './generals-worker.mjs';
import {loadPolicy} from './security-policy.mjs';
import {protectHostedFetch} from './access-gate.mjs';
export {GeneralsRoom};
const guarded=protectHostedFetch(worker.fetch.bind(worker));
export default {...worker,async fetch(request,env,ctx){
  try{loadPolicy(env);}catch{return new Response('Access denied',{status:403,headers:{'Cache-Control':'private, no-store'}});}
  return guarded(request,env,ctx);
}};
