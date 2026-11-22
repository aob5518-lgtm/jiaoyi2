"use strict";
const {test}=require("node:test"),A=require("node:assert/strict"),fs=require("fs"),os=require("os"),path=require("path");
const C=require("../strategy/turtle_4h/config"),S=require("../strategy/turtle_4h/signal"),B=require("../strategy/turtle_4h/book"),R=require("../strategy/turtle_4h/runtime"),P=require("../strategy/turtle_4h/provider"),F=require("./turtle_fixture");
const c=C.defaults,a=F.account();
function opened(side="long"){let b=B.initial(a);b.running=true;const data=F.market(F.NOW,side),e=F.event({data});b=B.advance(b,e,c);const next=F.market(F.NOW+1000,side);return B.advance(JSON.parse(JSON.stringify(b)),F.event({time:F.NOW+1000,data:next}),c);}
test("Frozen 4H defaults are separate from original daily turtles and contain no averaging",()=>{A.deepEqual(c,{entryBars:55,exitBars:20,atrPeriod:20,stopAtr:2,riskPerTrade:.005,leverage:1,direction:"both"});A.throws(()=>C.normalize({maxAdds:3}));A.throws(()=>C.normalize({riskPerTrade:".005"}));A.throws(()=>C.normalize({exitBars:60}));});
for(const patch of [{tradeMode:"live"},{platform:"hyperliquid"},{quoteAsset:"USDC"},{apiKey:"secret"},{strategyType:"classic"}])test("Paper account invariant rejects "+Object.keys(patch)[0],()=>A.throws(()=>C.assertAccount(F.account(patch))));
for(const side of ["long","short"])test("Closed 4H channel produces "+side+" without lookahead",()=>{const m=F.market(F.NOW,side);const before=JSON.stringify(m);const s=S.analyze(m.candles,c,F.NOW);A.equal(s.side,side);A.equal(s.upper,101);A.equal(s.lower,99);A.equal(s.closedAt,Math.floor(F.NOW/C.BAR)*C.BAR);m.candles.push({time:s.closedAt,open:100,high:999,low:1,close:999});A.equal(S.analyze(m.candles,c,F.NOW).side,side);m.candles.pop();A.equal(JSON.stringify(m),before);});
test("Unclosed breakout, missing candles and stale data cannot create signals",()=>{const m=F.market();A.equal(S.analyze(m.candles,c,m.candles.at(-1).time+10).side,null);m.candles.splice(30,1);A.equal(S.analyze(m.candles,c,F.NOW).code,"CANDLE_GAP");A.equal(S.analyze(F.market().candles,c,F.NOW+2*C.BAR).code,"CANDLE_STALE");});
test("Increased stop distance decreases quantity; leverage never increases chosen risk",()=>{let b=B.initial(a),d=F.market(),s=S.analyze(d.candles,c,F.NOW);const p=B.plan(b,a,c,d,s),wide=B.plan(b,a,{...c,stopAtr:4},d,s),lever=B.plan(b,a,{...c,leverage:3},d,s);A.ok(wide.qty<p.qty);A.equal(lever.qty,p.qty);A.equal(p.budget,50);});
test("Open is persisted pending before any fill; restart relinks order journal and consumes one new quote",()=>{const b=B.initial(a);b.running=true;const p=B.advance(b,F.event(),c);A.equal(p.position,null);A.equal(p.pending.status,"SUBMITTED");let next=B.advance(JSON.parse(JSON.stringify(p)),F.event(),c);A.equal(next.position,null);next=B.advance(next,F.event({time:F.NOW+1000,data:F.market(F.NOW+1000)}),c);A.ok(next.position.qty>0);A.equal(next.orders[0].status,"FILLED");A.equal(next.pending,null);A.ok(next.position.actualRisk<=50);A.ok(next.position.initialStop<next.position.entry);});
test("Short fill installs stop strictly above fill, with costs included in actual risk",()=>{const b=opened("short"),p=b.position;A.ok(p.initialStop>p.entry);A.ok(p.actualRisk>(p.stop-p.entry)*p.qty);A.ok(p.actualRisk<=p.budget);});
test("Liquidity bounds create one partial fill with cancelled remainder; polls do not add to it",()=>{const b=B.initial(a);b.running=true;let p=B.advance(b,F.event(),c),d=F.market(F.NOW+1000);d.quote.askQty=2;p=B.advance(p,F.event({time:F.NOW+1000,data:d}),c);A.equal(p.position.qty,.2);A.equal(p.orders[0].status,"PARTIAL_FILLED_CANCELLED");const n=B.advance(p,F.event({time:F.NOW+1000,data:d}),c);A.equal(n.position.qty,.2);A.equal(n.orders.length,1);});
test("Huge adverse fill gap still resizes to locked risk, never widens account risk",()=>{let b=B.initial(a);b.running=true;b=B.advance(b,F.event(),c);const d=F.market(F.NOW+1000);d.quote.bid=199.99;d.quote.ask=200.01;b=B.advance(b,F.event({time:F.NOW+1000,data:d}),c);A.ok(b.position.actualRisk<=50);A.ok(b.position.qty<b.orders[0].meta.qty);A.ok(b.position.stop<b.position.entry);});
test("Pause cancels new entries but preserves hard-stop exit for existing position",()=>{const b=opened();b.running=false;const d=F.market(F.NOW+2000);d.quote.bid=b.position.stop-1;d.quote.ask=d.quote.bid+.02;const p=B.advance(b,F.event({time:F.NOW+2000,data:d,marketOK:false}),c);A.equal(p.pending.kind,"close");A.equal(p.pending.meta.reason,"hard_sl");const d2=structuredClone(d);d2.quote.time=F.NOW+3000;const closed=B.advance(JSON.parse(JSON.stringify(p)),F.event({time:F.NOW+3000,data:d2}),c);A.equal(closed.position,null);A.equal(closed.trades.length,1);A.ok(closed.trades[0].exitPrice<=d2.quote.bid);A.equal(closed.orders.at(-1).status,"FILLED");A.ok(Math.abs(closed.balance-10000-closed.trades[0].netPnl)<1e-6);});
test("Hard stop takes priority over simultaneous channel exit and manual request",()=>{const b=opened(),d=F.market(F.NOW+2000);d.quote.bid=b.position.stop-2;d.quote.ask=d.quote.bid+.02;const out=B.advance(b,F.event({time:F.NOW+2000,data:d,analysis:{side:"short",closedAt:F.NOW+C.BAR,close:1,exitLow:99},manual:true}),c);A.equal(out.pending.meta.reason,"hard_sl");});
test("New config cannot alter pending or current-cycle risk and stop snapshots",()=>{const b=opened(),e=F.event({time:F.NOW+2000,data:F.market(F.NOW+2000)}),next=B.advance(b,e,{...c,stopAtr:5,riskPerTrade:.01});A.deepEqual(next.position.config,c);A.equal(next.position.budget,50);A.equal(next.position.initialStop,b.position.initialStop);});
test("Funding is side-correct, charged once, included in net results and rejects a coverage gap",()=>{const b=opened(),d=F.market(F.NOW+2000);d.funding=[{time:F.NOW+1500,rate:.001,price:100}];let n=B.advance(b,F.event({time:F.NOW+2000,data:d}),c);A.ok(n.position.funding<0);const funding=n.position.funding;n=B.advance(n,F.event({time:F.NOW+2000,data:d}),c);A.equal(n.position.funding,funding);d.fundingFrom=F.NOW+99999;A.throws(()=>B.advance(n,F.event({data:d}),c),/FUNDING_GAP/);});
test("Risk lock, unknown order, daily loss and portfolio denial all prevent entries",()=>{for(const type of ["risk","unknown","daily","portfolio"]){const b=B.initial(a);b.running=true;if(type==="risk")b.riskLock=true;if(type==="daily")b.day={date:new Date(F.NOW).toISOString().slice(0,10),startingEquity:10000,net:-201};const e=F.event({blocker:type==="unknown"?"未知委托":null,permit:()=>({allowed:type!=="portfolio",reason:"组合风险"})});const n=B.advance(b,e,c);A.equal(n.position,null);A.equal(n.pending,null);}});
test("Wrong source, stale/future quote, spread and missing specs are hard blockers",()=>{for(const change of [d=>d.source="spot",d=>d.symbol="BTCUSDT",d=>d.quote.time-=20000,d=>d.quote.time+=3000,d=>d.quote.ask*=1.01,d=>d.rules.step=0,d=>d.fundingComplete=false]){const d=F.market();change(d);A.throws(()=>P.validate(d,a,F.NOW));}});
test("Native provider uses only public fapi endpoints and preserves native timestamp",async()=>{const calls=[],m=F.market(),meta={symbols:[{symbol:"ETHUSDT",status:"TRADING",contractType:"PERPETUAL",quoteAsset:"USDT",filters:[{filterType:"MARKET_LOT_SIZE",stepSize:".001",minQty:".001",maxQty:"10000"},{filterType:"MIN_NOTIONAL",notional:"5"}]}]},p=P.create(async url=>{calls.push(url);if(url.includes("exchangeInfo"))return meta;if(url.includes("bookTicker"))return {bidPrice:104,askPrice:104.01,bidQty:100,askQty:100,time:F.NOW};if(url.includes("fundingRate"))return [];return m.candles.map(b=>[b.time,b.open,b.high,b.low,b.close]);},()=>F.NOW);const d=await p.load(a,c,F.NOW-10000);P.validate(d,a,F.NOW);A.equal(d.quote.time,F.NOW);A.equal(calls.length,4);A.ok(calls.every(u=>/^https:\/\/fapi.binance.com\/fapi\/v1\/(klines|ticker\/bookTicker|fundingRate|exchangeInfo)\?/.test(u)||u.endsWith("exchangeInfo")));});
async function runtime(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),"turtle-"));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));let clock=F.NOW,data=F.market(),fail=false;const deps={directory,now:()=>clock,provider:{load:async()=>{if(fail)throw Error("native timeout");return structuredClone(data);}},permit:()=>({allowed:true})};const r=R.create(deps),st={};r.commit(a,B.initial(a));return {r,st,directory,deps,update:(time,patch={})=>{clock=time;data=F.market(time);Object.assign(data,patch);},fail:()=>fail=true,recover:()=>fail=false};}

test("A hung read times out without changing the book; a late response cannot trade, and a later tick recovers",async t=>{
 const x=await runtime(t);let release,hang=true;
 const engine=R.create({...x.deps,readTimeoutMs:10,provider:{load:()=>hang?new Promise(r=>release=r):Promise.resolve(F.market())}});
 const file=path.join(x.directory,"turtle_4h_paper.json"),before=fs.readFileSync(file,"utf8");
 await A.rejects(engine.tick(a,x.st),/超时/);
 A.equal(engine.busy(a.id),false);A.equal(engine.view(a,x.st).fresh,false);
 release(F.market());await new Promise(r=>setImmediate(r));
 A.equal(fs.readFileSync(file,"utf8"),before);A.equal(engine.get(a).orders.length,0);
 hang=false;await engine.tick(a,x.st);A.equal(engine.view(a,x.st).fresh,true);A.equal(x.st.activeError,"");
});
test("Preflight uses response time; start does not replay the previously closed breakout",async t=>{const x=await runtime(t);await x.r.refresh(a);A.equal(x.r.preflight(a,x.st).allowed,true);x.r.control(a,x.st,"start");await x.r.tick(a,x.st);A.equal(x.r.get(a).pending,null);A.equal(x.r.get(a).running,true);});
test("Pending order survives runtime restart without duplicate order or changed snapshot",async t=>{const x=await runtime(t);let b=B.initial(a);b.running=true;b=B.advance(b,F.event(),c);x.r.commit(a,b);const restored=R.create(x.deps);x.update(F.NOW+1000);await restored.tick(F.account({turtleConfig:{...c,riskPerTrade:.01}}),x.st);A.equal(restored.get(a).orders.length,1);A.equal(restored.get(a).orders[0].status,"FILLED");A.equal(restored.get(a).position.budget,50);A.deepEqual(restored.get(a).position.config,c);});
test("Config hash conflict is rejected; active snapshot remains intact after save",async t=>{const x=await runtime(t);x.r.commit(a,opened());A.throws(()=>x.r.configure(a,c,"wrong"),/CONFIG_CONFLICT/);const meta=x.r.configure(a,{...c,entryBars:60},C.hash(c));A.equal(meta.nextCycleOnly,true);A.deepEqual(x.r.get(a).position.config,c);});
test("Corrupt or identity-mismatched books never silently reset equity",async t=>{const x=await runtime(t);A.throws(()=>x.r.get(F.account({simulationBalance:20000})),/IDENTITY/);const f=path.join(x.directory,"turtle_4h_paper.json");fs.writeFileSync(f,"bad");const r=R.create(x.deps);A.throws(()=>r.get(a),/LEDGER_REVIEW/);A.equal(fs.readFileSync(f,"utf8"),"bad");});
test("Quote outage disables valuation and recovery clears active error without deleting historical error",async t=>{const x=await runtime(t);x.r.commit(a,opened());await x.r.tick(a,x.st);x.update(F.NOW+30000);x.fail();await A.rejects(x.r.tick(a,x.st));const view=x.r.view(a,x.st);A.equal(view.price,null);A.equal(view.equity,null);A.equal(view.preflight.allowed,false);A.match(x.st.lastError,/timeout/);x.recover();await x.r.tick(a,x.st);A.equal(x.st.activeError,'');A.match(x.st.lastError,/timeout/);});
test("Pause during an in-flight market request cannot be overwritten by the completing tick",async t=>{
 const x=await runtime(t);let release,started;const ready=new Promise(r=>started=r),wait=new Promise(r=>release=r);
 const engine=R.create({...x.deps,provider:{load:async()=>{started();await wait;return F.market();}}});let b=engine.get(a);b.running=true;engine.commit(a,b);
 const ticking=engine.tick(a,x.st);await ready;engine.control(a,x.st,"pause");release();await ticking;A.equal(engine.get(a).running,false);A.equal(engine.get(a).pending,null);
});
test("Market evaluation uses completion time rather than request-start time",async t=>{
 const x=await runtime(t);let clock=F.NOW;const engine=R.create({...x.deps,now:()=>clock,provider:{load:async()=>{clock+=5000;return F.market(clock);}}});
 await engine.refresh(a);A.equal(engine.preflight(a,{}).allowed,true);A.equal(engine.view(a).updatedAt,F.NOW+5000);
});
test("Next candle thresholds include the just-closed bar and differ from the evaluated signal",()=>{
 const m=F.market(F.NOW,"long");
 m.candles.push({time:m.candles.at(-1).time+C.BAR,open:104,high:999,low:1,close:106});
 const s=S.analyze(m.candles,c,F.NOW);
 A.equal(s.upper,101);
 A.equal(s.next.upper,105);
 A.equal(s.next.lower,99);
 A.equal(s.next.closesAt,s.closedAt+C.BAR);
});
test("Native candle cache cannot promote a provisional bar across a 4H close",async()=>{
 const boundary=Math.floor(F.NOW/C.BAR)*C.BAR;
 let timestamp=boundary-1000,requests=0;
 const p=P.create(async url=>{
  if(url.includes("bookTicker"))return {bidPrice:104,askPrice:104.01,bidQty:100,askQty:100,time:timestamp};
  if(url.includes("fundingRate"))return [];
  if(url.includes("exchangeInfo"))return {symbols:[{symbol:"ETHUSDT",status:"TRADING",contractType:"PERPETUAL",quoteAsset:"USDT",filters:[]}]};
  requests++;
  return [[boundary-2*C.BAR,100,101,99,100],[boundary-C.BAR,100,107,99,requests===1?104:106]];
 },()=>timestamp);
 const before=await p.load(a,c,0);
 A.equal(before.candles.length,1);
 timestamp=boundary+1000;
 const after=await p.load(a,c,0);
 A.equal(requests,2);
 A.equal(after.candles.at(-1).close,106);
});
test("A failed native poll immediately hides previous price, valuation and next entry before the age limit",async t=>{
 const x=await runtime(t);
 x.r.commit(a,opened());
 await x.r.refresh(a);
 A.equal(x.r.view(a).fresh,true);
 x.fail();
 await A.rejects(x.r.refresh(a));
 const stopped=x.r.view(a);
 A.equal(stopped.fresh,false);
 A.equal(stopped.equity,null);
 A.equal(stopped.nextEntry,null);
 A.equal(stopped.market.state,"unavailable");
 A.equal(stopped.preflight.checkedAt,null);
 A.deepEqual(stopped.preflight.blockers,["native timeout"]);
 x.recover();
 await x.r.refresh(a);
 A.equal(x.r.view(a).market.state,"fresh");
});
test("An orphan submitted order or duplicate order ID locks restoration and preserves the ledger",async t=>{
 const x=await runtime(t),b=B.initial(a);b.orders=[{id:"orphan",status:"SUBMITTED",kind:"open"}];x.r.commit(a,b);const file=path.join(x.directory,"turtle_4h_paper.json"),before=fs.readFileSync(file,"utf8");
 A.throws(()=>R.create(x.deps).get(a),/LEDGER_REVIEW/);A.equal(fs.readFileSync(file,"utf8"),before);
});
test("Replay aggregates only complete UTC 4H groups and cannot use future bars",()=>{
 const {aggregate,hourPath}=require("../scripts/turtle_research");const start=Math.floor(F.NOW/C.BAR)*C.BAR,rows=Array.from({length:8},(_,i)=>({time:start+i*3600000,open:100+i,high:102+i,low:99+i,close:101+i})),four=aggregate(rows);A.equal(four.length,2);A.equal(four[0].close,104);A.equal(aggregate(rows.filter((_,i)=>i!==2)).length,1);A.deepEqual(hourPath(rows[0],"short"),[100,102,99,101]);A.deepEqual(hourPath(rows[0],"long"),[100,99,102,101]);
 A.equal(S.analyze(four,c,start+C.BAR-1).code,"WARMUP");
});
