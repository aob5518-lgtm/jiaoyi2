"use strict";

// Bound a read, including response-body consumption. Never wrap an order submission:
// a timed-out submission must keep its durable unknown-order state.
async function within(read, milliseconds=12000, label="行情读取") {
 const controller=new AbortController();let timer;
 try {
  return await Promise.race([
   Promise.resolve().then(()=>read(controller.signal)),
   new Promise((_,reject)=>{timer=setTimeout(()=>{
    reject(Error(label+"超时，请等待数据源恢复"));controller.abort();
   },milliseconds);})
  ]);
 } finally {clearTimeout(timer);}
}
function json(url,options={},milliseconds=12000,request=fetch,label="行情读取") {
 return within(async signal=>{
  const response=await request(url,{...options,signal:options.signal?AbortSignal.any([options.signal,signal]):signal});
  if(!response.ok)throw Error(label+" HTTP "+response.status);
  return await response.json();
 },milliseconds,label);
}
module.exports={within,json};
