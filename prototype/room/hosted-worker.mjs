// Dedicated hosted entry only: never deploy generals-worker.mjs directly.
import worker,{GeneralsRoom} from './generals-worker.mjs';
import {protectHostedFetch} from './access-gate.mjs';
export {GeneralsRoom};
export default {...worker,fetch:protectHostedFetch(worker.fetch.bind(worker))};
