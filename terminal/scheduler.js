"use strict";

// Independent lanes keep slow legacy synchronization out of the trading queue.
// An unfinished account retains its slot and identity; it is never retried in parallel.
function create({worker,limit=3,now=Date.now}) {
 const queues={active:new Map(),legacy:new Map()},running=new Map(),records=new Map();
 const widths={active:Math.max(1,Math.floor(limit)),legacy:1};
 function pump(lane) {
  let busy=[...running.values()].filter(v=>v.lane===lane).length;
  for(const [id,account] of queues[lane]) {
   if(busy>=widths[lane])break;
   queues[lane].delete(id);
   if(running.has(id))continue;
   const record={lane,startedAt:now(),finishedAt:null,error:null};
   running.set(id,record);records.set(id,record);busy++;
   Promise.resolve().then(()=>worker(account)).catch(error=>{record.error=error.message;}).finally(()=>{
    record.finishedAt=now();record.durationMs=record.finishedAt-record.startedAt;
    running.delete(id);pump(lane);
   });
  }
 }
 function enqueue(account,lane="active") {
  if(running.has(account.id)||queues.active.has(account.id)||queues.legacy.has(account.id))return false;
  queues[lane].set(account.id,account);pump(lane);return true;
 }
 function status(id) {
  const r=records.get(id);
  return {running:running.has(id),queued:queues.active.has(id)||queues.legacy.has(id),
   startedAt:r?.startedAt??null,finishedAt:r?.finishedAt??null,durationMs:r?.durationMs??null,error:r?.error??null};
 }
 return {enqueue,status};
}
module.exports={create};
