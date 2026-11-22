"use strict";
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const Read=require('../terminal/read-budget'),Scheduler=require('../terminal/scheduler'),Audit=require('../terminal/strategy-audit');
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('A response that delivers headers but never finishes its body releases the read budget',async()=>{
 let signal;
 await assert.rejects(Read.json('https://example.invalid',{},10,async(_url,options)=>{
  signal=options.signal;return {ok:true,json:()=>new Promise(()=>{})};
 }),/超时/);
 assert.equal(signal.aborted,true);
});
test('A hung legacy task cannot freeze healthy strategies or duplicate an unfinished account',async()=>{
 let release;const calls=[];
 const scheduler=Scheduler.create({limit:1,worker:a=>{calls.push(a.id);return a.id==='old'?new Promise(r=>release=r):Promise.resolve();}});
 scheduler.enqueue({id:'old'},'legacy');scheduler.enqueue({id:'one'});scheduler.enqueue({id:'two'});
 await turn();await turn();
 assert.deepEqual(calls,['old','one','two']);
 assert.equal(scheduler.enqueue({id:'old'},'legacy'),false);
 assert.equal(scheduler.status('old').running,true);
 assert.equal(scheduler.status('two').running,false);
 release();await turn();assert.equal(scheduler.status('old').running,false);
});
test('A failed account releases its slot and records an actionable error without dropping queued work',async()=>{
 const calls=[],scheduler=Scheduler.create({limit:1,worker:async a=>{calls.push(a.id);if(a.id==='bad')throw Error('native timeout');}});
 scheduler.enqueue({id:'bad'});scheduler.enqueue({id:'next'});await turn();await turn();
 assert.deepEqual(calls,['bad','next']);assert.equal(scheduler.status('bad').error,'native timeout');
 assert.equal(scheduler.status('next').running,false);
});
test('Repeated polling of one closed candle cannot duplicate signal evidence',()=>{
 let a=Audit.observe(null,{closedAt:100,code:'READY',side:'long'},110);
 for(let n=0;n<20;n++)a=Audit.observe(a,{closedAt:100,code:'READY',side:'long'},120+n);
 assert.equal(a.bars,1);assert.equal(a.signals,1);assert.equal(a.recent.length,1);
 a=Audit.observe(a,{closedAt:200,code:'WAIT_TREND'},210);
 assert.equal(a.bars,2);assert.equal(a.signals,1);assert.equal(a.reasons.WAIT_TREND,1);
});
test('Review reports finite net expectancy and closed-trade drawdown without inventing a Live starting balance',()=>{
 const {statistics}=require('../scripts/platform_review'),trades=[{time:1,netPnl:20},{time:2,netPnl:-10},{time:3,netPnl:-30}];
 const paper=statistics(trades,100);
 assert.equal(paper.profitFactor,.5);assert.equal(paper.expectancy,-20/3);assert.equal(paper.worstTrade,-30);
 assert.ok(Math.abs(paper.maxDrawdownPct-100/3)<1e-10);
 assert.equal(statistics(trades,null).maxDrawdownPct,null);
 assert.equal(statistics([],100).expectancy,null);
});
test('Current active orders and submissions in the last 24 hours remain separate measures',()=>{
 const book={running:true,position:null,pending:{id:'p'},trades:[],realized:0,orders:[
  {status:'FILLED',submittedAt:9990},{status:'CANCELLED',submittedAt:9991},{status:'SUBMITTED',submittedAt:9992}
 ]};
 const rows=Audit.overview({accounts:[{id:'a',name:'a',tradeMode:'simulation'}],classicPaper:{get:()=>null},
  independentEngine:()=>({get:()=>book,view:()=>({fresh:true,market:{state:'fresh'},decision:{reason:'waiting'}})}),
  scheduler:{status:()=>({})},state:()=>({}),now:10000});
 assert.equal(rows[0].activeOrders,1);assert.equal(rows[0].submitted24h,3);
});
test('A stale classic quote survives restart as an explicitly historical valuation, without becoming executable',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'classic-quote-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const Classic=require('../terminal/classic-paper'),account={id:'paper',platform:'binance',symbol:'ETH',quoteAsset:'USDT',
  strategyType:'classic',tradeMode:'simulation',simulationEnabled:true,simulationBalance:10000};
 const runtime=Classic.create(directory);runtime.configure(account,{});runtime.control(account,'start');
 runtime.mark(account,1000,1800000000000);
 const before=fs.readFileSync(path.join(directory,'classic_paper_runtime.json'),'utf8'),restored=Classic.create(directory);
 const view=restored.view(account,1800000061000);
 assert.equal(view.fresh,false);assert.equal(view.mark,null);assert.equal(view.equity,null);
 assert.equal(view.lastValuation.mark,1000);assert.equal(view.lastValuation.at,1800000000000);
 assert.ok(view.position);assert.ok(view.plan.add.price>0&&view.plan.exit.price>0);
 assert.equal(fs.readFileSync(path.join(directory,'classic_paper_runtime.json'),'utf8'),before);
});
