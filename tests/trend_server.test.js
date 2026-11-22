const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm'),{EventEmitter}=require('events'),{createRequire}=require('module');
const base=path.resolve(__dirname,'..');
function setup(t,env={},leverageSource){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'trend-server-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const acc={id:'legacy',name:'legacy',platform:'hyperliquid',address:'0xabc',privateKey:'0x'+'1'.repeat(64),apiKey:'key',apiSecret:'secret',starkPrivateKey:'stark-secret',publicKey:'pub',vault:'vault',symbol:'ETH',quoteAsset:'USDC',side:'long',strategyType:'classic',tradeMode:'simulation',simulationEnabled:true,simulationBalance:10000,leverage:5,baseAmount:100,addAmount:100,takeProfit:.01,addTrigger:.01,maxAdds:2,interval:15000,running:false};
 fs.writeFileSync(path.join(directory,'config.json'),JSON.stringify({currentAccountId:acc.id,accounts:[acc]}));
 fs.writeFileSync(path.join(directory,'auth.json'),JSON.stringify({adminUsername:'test',adminPassword:'test'}));
 fs.writeFileSync(path.join(directory,'simulation_orders.json'),JSON.stringify({legacy:[]}));
 const raw=fs.readFileSync(path.join(base,'server.js'),'utf8').split('\ninitSdk()')[0];
 let handler;const req=createRequire(path.join(base,'server.js'));
 const ctx={require:n=>n==='http'?{createServer:fn=>{handler=fn;return{close(){}};}}:
  n==="./market_leverage"&&leverageSource?{create:()=>({load:leverageSource})}:req(n),__dirname:directory,console,Buffer,URL,URLSearchParams,AbortController,fetch:()=>{throw Error('禁止测试访问网络');},setInterval:()=>0,setTimeout:()=>0,clearTimeout:()=>{},process:{...process,env:{...process.env,...env},on(){}}};
 vm.createContext(ctx);vm.runInContext(raw,ctx);vm.runInContext('ensureAccountStates()',ctx);
 async function call(url,body,auth=true){
  const sid=auth?vm.runInContext('createSession("test")',ctx):'';
  const req=new EventEmitter();Object.assign(req,{url,method:body===undefined?'GET':'POST',headers:{cookie:'sid='+sid},destroy(){}});
  return await new Promise((resolve)=>{let code,headers={};const res={writeHead:(n,h={})=>{code=n;headers=h;},end:text=>{let data;try{data=JSON.parse(text);}catch(e){data=text;}resolve({code,headers,data,text:String(text||'')});}};handler(req,res);if(body!==undefined){req.emit('data',JSON.stringify(body));req.emit('end');}});
 }
 return{ctx,call,directory};
}

test("图示波段认证接口创建独立停止 Paper 账本、保存自身参数并防止旧接口或凭据混入",async t=>{
 const C=require("../strategy/chart_swing_1h/config"),f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"});
 const before=vm.runInContext("JSON.stringify(config.accounts[0])",f.ctx),route="/api/v4/swing";
 for(const path of ["/accounts","/status?id=x","/history?id=x"])assert.equal((await f.call(route+path,undefined,false)).code,401);
 assert.equal((await f.call(route+"/accounts",{name:"Invalid",symbol:"ETH",apiKey:"x"})).code,400);
 const created=await f.call(route+"/accounts",{name:"Chart ETH",symbol:"ETH",initialEquity:10000});
 assert.equal(created.code,200);const id=created.data.id;
 const s=(await f.call(route+"/status?id="+id)).data.snapshot;
 assert.equal(s.running,false);assert.equal(s.allowLive,false);assert.equal(s.realOrderPermission,false);
 assert.equal(s.strategyType,C.ID);assert.equal(s.configHash,C.hash(C.defaults));
 assert.equal((await f.call("/api/v4/desk?id="+id)).data.selected.strategy,"图示波段 1H");
 assert.equal((await f.call("/api/v4/turtle/status?id="+id)).code,400);
 assert.equal((await f.call("/api/v4/connections/update",{id,apiKey:"x"})).code,400);
 assert.equal((await f.call("/api/config",{id,strategyType:"classic",tradeMode:"live"})).code,410);
 assert.equal((await f.call(route+"/config",{id,expectedHash:s.configHash,config:{riskPerTrade:.004,channelBars:24}})).code,200);
 const saved=(await f.call(route+"/status?id="+id)).data.snapshot;
 assert.equal(saved.config.channelBars,24);assert.equal(saved.config.riskPerTrade,.004);assert.equal(saved.running,false);
 assert.equal((await f.call(route+"/control",{id,action:"start",confirm:true,expectedHash:s.configHash})).code,400);
 assert.equal((await f.call(route+"/history?id="+id)).data.total,0);
 assert.equal(vm.runInContext("JSON.stringify(config.accounts[0])",f.ctx),before);
 assert.ok(fs.existsSync(path.join(f.directory,C.ledgerName)));
});
test("Native account reads are shared, invalidated on credential changes and never publish late old positions",async t=>{
 const f=setup(t);
 vm.runInContext('let nativeCalls=0,nativeRelease;checkAccountConnection=async()=>{nativeCalls++;return new Promise(resolve=>nativeRelease=resolve);};',f.ctx);
 const one=vm.runInContext('readNativeConnection(config.accounts[0]).catch(()=>null)',f.ctx);
 const two=vm.runInContext('readNativeConnection(config.accounts[0]).catch(()=>null)',f.ctx);
 assert.equal(vm.runInContext("nativeCalls",f.ctx),1);
 vm.runInContext('invalidateConnectionRead("legacy");nativeRelease({balance:100,positions:[{entry:111,leverage:2}]})',f.ctx);
 assert.equal(await one,null);assert.equal(await two,null);
 assert.equal(vm.runInContext('connectionSnapshots.has("legacy")',f.ctx),false);
 vm.runInContext('checkAccountConnection=async()=>({balance:200,checkedAt:Date.now(),positions:[{entry:222,leverage:7}]});',f.ctx);
 const result=await vm.runInContext('readNativeConnection(config.accounts[0])',f.ctx);
 assert.equal(result.positions[0].leverage,7);
 f.ctx.setTimeout=callback=>setImmediate(callback);f.ctx.clearTimeout=clearImmediate;
 vm.runInContext('invalidateConnectionRead("legacy");checkAccountConnection=()=>new Promise(()=>{});',f.ctx);
 assert.equal(await vm.runInContext('readNativeConnection(config.accounts[0]).catch(()=>null)',f.ctx),null);
 assert.equal(vm.runInContext('connectionSnapshots.get("legacy").summary===undefined',f.ctx),true);
});

test("Live connection creation and Paper archive/restore use real authenticated routes without granting trading or changing books",async t=>{
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"}),route="/api/v4/connections",before=vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx);
 assert.equal((await f.call(route+"/archive-preview",{id:"legacy"},false)).code,401);
 const live=await f.call(route+"/create",{name:"Native ETH",platform:"binance",symbol:"ETH",accountMode:"live",confirmLive:true,apiKey:"fake-key",apiSecret:"fake-secret"});
 assert.equal(live.code,200);
 const a=JSON.parse(fs.readFileSync(path.join(f.directory,"config.json"))).accounts.find(a=>a.id===live.data.account.id);
 assert.equal(a.tradeMode,"live");assert.equal(a.simulationEnabled,false);assert.equal(a.strategyType,"connection_only");assert.equal(a.running,false);
 const status=(await f.call("/api/v4/desk?id="+a.id)).data;
 assert.equal(status.snapshot.equity,null);assert.equal(status.snapshot.position,null);assert.equal(status.snapshot.native,true);
 assert.equal((await f.call("/api/v4/control",{id:a.id,action:"start"})).code,410);
 assert.doesNotMatch(JSON.stringify((await f.call(route)).data),/fake-secret|fake-key/);
 const created=await f.call("/api/v4/swing/accounts",{name:"Archive Paper",symbol:"ETH"});
 const id=created.data.id,file=path.join(f.directory,"chart_swing_1h_paper.json"),book=fs.readFileSync(file,"utf8");
 const p=(await f.call(route+"/archive-preview",{id})).data.review;assert.equal(p.allowed,true,JSON.stringify(p));
 const archived=await f.call(route+"/archive",{id,confirm:true,expectedVersion:p.version});assert.equal(archived.code,200);
 assert.equal((await f.call("/api/account/select",{id})).code,409);
 assert.equal((await f.call("/api/v4/turtle/accounts")).data.accounts.some(account=>account.id===id),false);
 assert.equal((await f.call(route)).data.accounts.some(account=>account.id===id&&account.archivedAt),true);
 assert.equal((await f.call("/api/v4/swing/control",{id,action:"start",confirm:true})).code,400);
 assert.equal(fs.readFileSync(file,"utf8"),book);
 assert.equal((await f.call(route+"/restore",{id,confirm:true,expectedVersion:archived.data.account.lifecycleVersion})).code,200);
 assert.equal((await f.call("/api/v4/turtle/accounts")).data.accounts.some(account=>account.id===id),true);
 assert.equal(fs.readFileSync(file,"utf8"),book);
 assert.equal(vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx),before);
});

test("海龟 4H 真实服务器路由要求登录，创建独立停止账户且保留原配置",async t=>{
 const f=setup(t),before=vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx);
 assert.equal((await f.call('/api/v4/turtle/accounts',undefined,false)).code,401);
 assert.equal((await f.call('/api/v4/turtle/control',{action:'start'},false)).code,401);
 const created=await f.call('/api/v4/turtle/accounts',{name:'Turtle ETH',symbol:'ETH',initialEquity:10000});assert.equal(created.code,200);
 const id=created.data.id,status=await f.call('/api/v4/turtle/status?id='+id);assert.equal(status.code,200);assert.equal(status.data.snapshot.running,false);assert.equal(status.data.snapshot.allowLive,false);
 assert.equal(vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx),before);
 assert.equal((await f.call('/api/v4/desk?id='+id)).data.selected.strategy,'海龟趋势 4H');
 assert.equal((await f.call('/api/v4/control',{id,action:'start'})).code,400);
});
test("海龟 Paper 账户不能从原连接入口添加密钥或通过兼容参数接口改策略",async t=>{
 const f=setup(t),id=(await f.call('/api/v4/turtle/accounts',{name:'Turtle ETH',symbol:'ETH'})).data.id;
 const before=vm.runInContext('JSON.stringify(config.accounts.find(a=>a.id==='+JSON.stringify(id)+'))',f.ctx);
 assert.equal((await f.call('/api/v4/connections/update',{id,apiKey:'forbidden',apiSecret:'forbidden'})).code,400);
 assert.equal((await f.call('/api/v4/config',{id,strategyType:'classic',config:{}})).code,400);
 assert.equal(vm.runInContext('JSON.stringify(config.accounts.find(a=>a.id==='+JSON.stringify(id)+'))',f.ctx),before);
});
test("找底摸顶使用独立认证路由、策略配置和完整分页账本，禁止接入旧账户或真实凭据",async t=>{
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"}),route="/api/v4/reversal",C=require("../strategy/reversal_4h/config");
 const before=vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx);
 assert.equal((await f.call(route+"/accounts",undefined,false)).code,401);
 assert.equal((await f.call(route+"/history?id=legacy",undefined,false)).code,401);
 assert.equal((await f.call(route+"/accounts",{name:"Rejected",symbol:"ETH",apiKey:"test"})).code,400);
 const created=await f.call(route+"/accounts",{name:"Reversal ETH",symbol:"ETH",initialEquity:10000});
 assert.equal(created.code,200);
 const {id}=created.data;
 const s=(await f.call(route+"/status?id="+id)).data.snapshot;
 assert.equal(s.running,false);
 assert.equal(s.realOrderPermission,false);
 assert.equal(s.strategyType,C.ID);
 assert.equal((await f.call("/api/v4/desk?id="+id)).data.selected.strategy,"找底摸顶 4H");
 assert.equal((await f.call("/api/v4/turtle/status?id="+id)).code,400);
 assert.equal((await f.call(route+"/status?id=legacy")).code,400);
 assert.equal((await f.call(route+"/control",{id,action:"start",confirm:true,expectedHash:"stale"})).code,400);
 assert.equal((await f.call("/api/v4/connections/update",{id,apiKey:"test"})).code,400);
 assert.equal((await f.call(route+"/config",{id,expectedHash:s.configHash,config:{...C.defaults,riskPerTrade:.006}})).code,200);
 assert.equal((await f.call(route+"/status?id="+id)).data.snapshot.config.riskPerTrade,.006);
 assert.equal((await f.call(route+"/history?id="+id+"&offset=30")).data.total,0);
 assert.equal(vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx),before);
 assert.ok(fs.existsSync(path.join(f.directory,C.ledgerName)));
 assert.equal(fs.existsSync(path.join(f.directory,"turtle_4h_paper.json")),false);
});
test("资金费率对冲仅创建独立且停止的 Paper 账户，拒绝凭据与跨策略路由，支持保存和读取历史",async t=>{
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"}),route="/api/v4/carry",C=require("../strategy/funding_carry/config");
 assert.equal((await f.call(route+"/accounts",undefined,false)).code,401);
 assert.equal((await f.call(route+"/accounts",{name:"Carry",symbol:"BTC",tradeMode:"live"})).code,400);
 const created=await f.call(route+"/accounts",{name:"Carry",symbol:"BTC"});
 assert.equal(created.code,200);
 const id=created.data.id;
 const status=(await f.call(route+"/status?id="+id)).data.snapshot;
 assert.equal(status.running,false);
 assert.equal(status.allowLive,false);
 assert.equal(status.carry.phase,"flat");
 assert.equal((await f.call("/api/v4/desk?id="+id)).data.selected.strategy,"资金费率对冲");
 assert.equal((await f.call("/api/v4/connections/update",{id,apiSecret:"test"})).code,400);
 assert.equal((await f.call("/api/v4/reversal/status?id="+id)).code,400);
 assert.equal((await f.call(route+"/config",{id,expectedHash:status.configHash,config:{allocationPct:.25}})).code,200);
 assert.equal((await f.call(route+"/history?id="+id)).data.total,0);
 assert.equal((await f.call(route+"/status?id="+id)).data.snapshot.configHash,C.hash({allocationPct:.25}));
 assert.ok(fs.existsSync(path.join(f.directory,"funding_carry_paper.json")));
});
test("短线顺势回踩分离模拟账户、参数、历史与旧策略权限",async t=>{
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"}),route="/api/v4/pullback",C=require("../strategy/pullback_15m/config");
 assert.equal((await f.call(route+"/accounts",undefined,false)).code,401);
 assert.equal((await f.call(route+"/accounts",{name:"Pullback",symbol:"BTC",tradeMode:"live"})).code,400);
 const account=await f.call(route+"/accounts",{name:"Pullback",symbol:"BTC"});
 assert.equal(account.code,200);
 const id=account.data.id, current=(await f.call(route+"/status?id="+id)).data.snapshot;
 assert.equal(current.running,false);
 assert.equal(current.realOrderPermission,false);
 assert.equal((await f.call("/api/v4/connections/update",{id,apiKey:"test"})).code,400);
 assert.equal((await f.call("/api/v4/desk?id="+id)).data.selected.strategy,"短线顺势回踩");
 assert.equal((await f.call("/api/v4/turtle/status?id="+id)).code,400);
 assert.equal((await f.call(route+"/config",{id,expectedHash:current.configHash,config:{minNetR:1.4}})).code,400);
 assert.equal((await f.call(route+"/config",{id,expectedHash:current.configHash,config:{riskPerTrade:.004}})).code,200);
 assert.equal((await f.call(route+"/status?id="+id)).data.snapshot.configHash,C.hash({riskPerTrade:.004}));
 assert.equal((await f.call(route+"/history?id="+id)).data.total,0);
 assert.ok(fs.existsSync(path.join(f.directory,C.ledgerName)));
});
test("五种工作台策略保存杠杆按具体交易所档位核验，保留旧档位和模式",async t=>{
 let unavailable=false;
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"},async a=>{
  if(unavailable)throw Error("no market evidence");
  const max=a.platform==="hyperliquid"?25:150;
  return {market:a.symbol,source:"test",maxLeverage:max,tiers:[{floor:0,cap:10000,maxLeverage:max},{floor:10000,cap:null,maxLeverage:10}]};
 });
 const desk="/api/v4/desk";
 assert.equal((await f.call(desk+"/leverage?id=legacy",undefined,false)).code,401);
 assert.equal((await f.call(desk+"/leverage?id=legacy")).data.spec.maxLeverage,25);
 const classic={side:"long",leverage:25,maxAdds:1,baseAmount:100,addAmount:100,takeProfit:.01,addTrigger:.01};
 assert.equal((await f.call(desk+"/settings",{id:"legacy",settings:classic})).code,200);
 const denied=await f.call(desk+"/settings",{id:"legacy",settings:{...classic,baseAmount:9950}});
 assert.match(denied.data.error,/最高 10 倍/);
 assert.equal((await f.call(desk+"?id=legacy")).data.snapshot.settings.leverage,25);
 for(const mode of ["turtle","reversal","carry","pullback"]){
  const route="/api/v4/"+mode;
  const created=await f.call(route+"/accounts",{name:"Leverage "+mode,symbol:"ETH"});
  assert.equal(created.code,200);
  const {id}=created.data;
  const snapshot=async()=>(await f.call(route+"/status?id="+id)).data.snapshot;
  const initial=await snapshot();
  assert.equal(initial.config.leverage,1);
  const payload={id,expectedHash:initial.configHash,config:{...initial.config,leverage:125}};
  assert.equal((await f.call(route+"/config",payload)).code,200);
  const saved=await snapshot();
  assert.equal(saved.config.leverage,125);
  assert.equal(saved.realOrderPermission,false);
  assert.equal(saved.running,false);
  const bad={...payload,expectedHash:saved.configHash,config:{...saved.config,leverage:151}};
  assert.match((await f.call(route+"/config",bad)).data.error,/最高 150 倍/);
  unavailable=true;
  assert.match((await f.call(route+"/config",{...bad,config:{...saved.config,leverage:100}})).data.error,/暂未取得/);
  unavailable=false;
  assert.equal((await snapshot()).configHash,saved.configHash);
 }
});
test("Workbench background GET returns immediately during a hung native read without fabricating balances",async t=>{
 const f=setup(t);vm.runInContext('Object.assign(config.accounts[0],{tradeMode:"live",simulationEnabled:false});classicLive.inspect=()=>new Promise(()=>{});',f.ctx);
 const at=Date.now(),result=await f.call('/api/v4/desk?refresh=background&id=legacy');
 assert.equal(result.code,200);assert.equal(result.data.snapshot.equity,null);
 assert.equal(result.data.snapshot.updatedAt,null);assert.ok(Date.now()-at<1000);
});

test("经典后台在真实 tick 入口执行模拟首仓和止盈，暂停及重启保留账本", async t => {
 const f=setup(t), route="/api/v4/desk", settings={side:"long",leverage:1,baseAmount:100,addAmount:100,maxAdds:1,addTrigger:.01,takeProfit:.01};
 fs.writeFileSync(path.join(f.directory,"profit_history.json"),"{}");
 assert.equal((await f.call(route,undefined,false)).code,401);
 assert.equal((await f.call(route+"/settings",{id:"legacy",settings})).code,200);
 assert.equal((await f.call(route)).data.selected.running,false);
 vm.runInContext('getFreshMarketPrice=async()=>100',f.ctx); // Classic uses its configured native venue.
 assert.equal((await f.call(route+"/control",{id:"legacy",action:"start"})).code,200);
 await vm.runInContext('getFreshMarketPrice=async()=>100;tickAccount(config.accounts[0])',f.ctx);
 const open=(await f.call(route)).data.snapshot;
 assert.equal(open.position.qty,1);assert.ok(open.position.takeProfit>100);
 assert.equal((await f.call('/api/manual-order',{reduceOnly:true,confirm:true,size:1})).code,409);
 assert.equal((await f.call(route+"/settings",{id:"legacy",settings})).code,400);
 assert.equal((await f.call(route+"/control",{id:"legacy",action:"close"})).code,400);
 const stored=require("../terminal/classic-paper").create(f.directory);
 assert.equal(stored.get("legacy").position.qty,1);
 await f.call("/api/stop",{});
 await vm.runInContext('getFreshMarketPrice=async()=>98;tickAccount(config.accounts[0])',f.ctx);
 assert.equal((await f.call(route)).data.snapshot.position.adds,0);
 await vm.runInContext('getFreshMarketPrice=async()=>103;tickAccount(config.accounts[0])',f.ctx);
 const closed=(await f.call(route)).data.snapshot;
 assert.equal(closed.position,null);assert.equal(closed.running,false);assert.ok(closed.realized>0);
 const history=(await f.call(route+"/history")).data;
 assert.equal(history.total,1);assert.equal(history.items[0].reason,"策略止盈");
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,"simulation_orders.json"),"utf8")).legacy.length,0);
});
test("经典模拟后台拒绝模式不明确或有旧订单证据的账户接入",async t=>{
 for(const condition of ["ambiguous","ledger"]){
  const f=setup(t);fs.writeFileSync(path.join(f.directory,"profit_history.json"),"{}");
  if(condition==="ambiguous")vm.runInContext('config.accounts[0].simulationEnabled=false',f.ctx);
  if(condition==="ledger")fs.writeFileSync(path.join(f.directory,"simulation_orders.json"),'{"legacy":[{"status":"UNKNOWN"}]}');
  const result=await f.call("/api/v4/desk/settings",{id:"legacy",settings:{}});assert.equal(result.code,400,condition);
  assert.equal(fs.existsSync(path.join(f.directory,"classic_paper_runtime.json")),false);
 }
});
test("真实账户保存独立实盘参数，保留历史配置并要求明确启动",async t=>{
 const f=setup(t);
 vm.runInContext('Object.assign(config.accounts[0],{tradeMode:"live",simulationEnabled:false})',f.ctx);
 const original=vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx);
 const saved=await f.call("/api/v4/desk/settings",{id:"legacy",strategy:"turtle_4h_v1",settings:{}});
 assert.equal(saved.code,200);
 assert.equal(fs.existsSync(path.join(f.directory,"classic_paper_runtime.json")),false);
 const state=JSON.parse(fs.readFileSync(path.join(f.directory,"classic_live_runtime.json")));
 assert.equal(state.books.legacy.strategy,"turtle_4h_v1");
 assert.equal(state.books.legacy.running,false);
 assert.equal(state.books.legacy.position,null);
 assert.equal(vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx),original);
 assert.equal((await f.call("/api/v4/desk/control",{id:"legacy",action:"start"})).code,400);
});
test("经典模拟固定金额补仓、次数上限及双向成交成本",()=>{
 const C=require("../terminal/classic-paper"), start=Date.now();
 for(const side of ["long","short"]){
  const book={settings:{...C.defaults,side,maxAdds:1},cost:{entryFee:.0005,exitFee:.0005,slippage:.0005},running:true,balance:10000,realized:0,lastActionAt:0,position:null,trades:[]};
  const opened=C.step(book,100,start).book;
  const adverse=side==="long"?98:102;
  assert.equal(C.step(opened,adverse,start+59999).book,opened);
  const added=C.step(opened,adverse,start+60000).book;assert.equal(added.position.adds,1);
  assert.ok(Math.abs((added.position.qty-opened.position.qty)*adverse-100)<1e-7);
  assert.equal(C.step(added,side==="long"?95:105,start+120000).book,added);
  const closed=C.step(added,100,start+121000,true).book;
  assert.equal(closed.running,false);assert.equal(closed.position,null);assert.ok(closed.trades[0].tradingFee>0);
  assert.equal(closed.realized,closed.trades[0].netPnl);
 }
});
test("经典单页计划保留首仓成交与逐笔补仓，旧记录不伪造首仓价",()=>{
 const C=require("../terminal/classic-paper"), start=Date.now();
 for(const side of ["long","short"]){
  const book={settings:{...C.defaults,side,maxAdds:2},cost:{entryFee:.0005,exitFee:.0005,slippage:.0005},running:true,balance:10000,realized:0,lastActionAt:0,position:null,trades:[]};
  const opened=C.step(book,100,start).book;
  const added=C.step(opened,side==="long"?98:102,start+60000).book;
  const p=C.tradePlan(added,100,start+61000);
  assert.equal(p.first.price,opened.position.entry);assert.equal(p.fills.length,2);assert.equal(p.add.amount,100);
  assert.equal(p.add.lastPrice,added.position.lastFill);assert.equal(p.add.done,1);
  assert.ok(Math.abs(p.add.quantity*p.add.price-100)<1e-8);
  added.running=false;
  const stopped=C.tradePlan(added,100,start+62000);
  assert.equal(stopped.add.status,"已暂停");assert.equal(stopped.add.price,p.add.price);
  delete added.position.firstFill;delete added.position.fills;
  assert.equal(C.tradePlan(added,100).first.price,null);
  assert.equal(C.step(added,101,start+63000,true).book.trades[0].firstFill,null);
 }
});
test("仅经典模式关闭所有旧创建启动入口，保留只读核对和退出能力", async t=>{
 const f=setup(t,{JUST_AGENT_CLASSIC_ONLY:"1"});
 for(const route of ["/api/start","/api/start-all","/api/account/create","/api/config","/api/v4/accounts","/api/v4/config","/api/v4/shadow","/api/v4/migrate","/api/compound/start","/api/compound/create","/api/compound/config","/api/trend-only/config","/api/trend-only/confirm"]){
  assert.equal((await f.call(route,{})).code,410,route);
  assert.equal((await f.call(route,{},false)).code,401,route);
 }
 assert.equal((await f.call("/api/v4/control",{id:"legacy",action:"start"})).code,410);
 assert.equal((await f.call("/api/v5/status")).code,410);
 assert.equal((await f.call("/api/v4/desk")).code,200);
 assert.equal((await f.call("/api/v4/connections")).code,200);
 assert.equal((await f.call("/intelligent-trend.html")).headers.Location,"/");
 assert.equal(vm.runInContext("stateMap.legacy.positionQty",f.ctx),0);
 assert.equal((await f.call("/api/v4/control",{id:"legacy",action:"pause"})).code,200);
});
test('危险删除接口永久拒绝，不修改Legacy账户、历史、Smart或模拟账本',async t=>{const f=setup(t);vm.runInContext('historyMap.legacy=[{id:"retained",netPnl:8}];smartRuntimeMap.legacy={riskLock:true};simulationOrdersMap.legacy=[{status:"UNKNOWN"}]',f.ctx);const before=vm.runInContext('JSON.stringify({config,historyMap,smartRuntimeMap,simulationOrdersMap,stateMap})',f.ctx);const r=await f.call('/api/account/delete',{id:'legacy',force:true});assert.equal(r.code,410);assert.equal(r.data.code,'ACCOUNT_DELETE_DISABLED');assert.equal(vm.runInContext('JSON.stringify({config,historyMap,smartRuntimeMap,simulationOrdersMap,stateMap})',f.ctx),before);assert.equal((await f.call('/api/account/delete',{},false)).code,401);});
test('V5研究接口必须登录，读取不会改生产账户/运行时/历史',async t=>{const f=setup(t),before=vm.runInContext('JSON.stringify({config,historyMap,smartRuntimeMap,simulationOrdersMap,stateMap})',f.ctx);assert.equal((await f.call('/api/v5/status',undefined,false)).code,401);for(const page of ['/legacy-terminal.html','/safety-console.html','/intelligent-trend.html'])assert.match((await f.call(page,undefined,false)).headers.Location,/login/);assert.equal((await f.call('/api/v4/connections',undefined,false)).code,401);const connections=await f.call('/api/v4/connections');assert.equal(connections.code,200);assert.equal(connections.data.accounts[0].hasPrivateKey,true);assert.equal(JSON.stringify(connections.data).includes('stark-secret'),false);const r=await f.call('/api/v5/status');assert.equal(r.code,200);assert.equal(r.data.allowLive,false);assert.equal(r.data.accounts.length,0);assert.equal(vm.runInContext('JSON.stringify({config,historyMap,smartRuntimeMap,simulationOrdersMap,stateMap})',f.ctx),before);assert.equal(fs.existsSync(path.join(f.directory,'.v5-research')),false);});
async function migrate(f,config){const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,200,r.text);return config?f.call('/api/trend-only/config',{accountId:'legacy',strategyType:'trend_only_v3',config}):r;}
// Historical V1/V2 status/recovery fixtures are seeded directly, never created through a retired upgrade API.
function seedLegacy(f,version){f.ctx.seedVersion=version;vm.runInContext('Object.assign(config.accounts[0],{strategyType:"trend_only_"+seedVersion,strategyMode:"Trend Only "+seedVersion.toUpperCase(),trendOnlyConfig:require(seedVersion==="v1"?"./trend_only":"./trend_only_v2").normalizeConfig({}),leverage:10,maxAdds:0});saveConfig(config);trendRuntime.resetForStrategySwitch(config.accounts[0],"trend_only_"+seedVersion)',f.ctx);}
test('V4全部终端接口要求登录且不返回密钥',async t=>{const f=setup(t);for(const route of ['terminal','history','analysis'])assert.equal((await f.call('/api/v4/'+route,undefined,false)).code,401);assert.equal((await f.call('/api/v4/control',{action:'start'},false)).code,401);const r=await f.call('/api/v4/terminal');assert.equal(r.code,200);for(const value of ['stark-secret','0x'+'1'.repeat(64),'"apiSecret"','"privateKey"'])assert.equal(r.text.includes(value),false);assert.equal(r.data.account.hasPrivateKey,true);assert.equal(r.data.overview.policy.status,'LEGACY_RESTRICTED');});
test('V4未知策略不回退经典引擎，创建和启动均阻断',async t=>{const f=setup(t);vm.runInContext('config.accounts[0].strategyType="unrecognized_bot"',f.ctx);assert.equal(vm.runInContext('getStrategyType(config.accounts[0])',f.ctx),'unrecognized_bot');const r=await f.call('/api/v4/terminal');assert.equal(r.data.overview.status,'UNSUPPORTED_STRATEGY');assert.equal((await f.call('/api/start',{})).code,400);assert.equal((await f.call('/api/v4/control',{id:'legacy',action:'start'})).code,400);assert.equal((await f.call('/api/v4/accounts',{strategyType:'classic'})).code,400);});
test('V4三策略能力如实展示，新建V3/4H可用，Short-Term不能伪造独立Paper账户',async t=>{const f=setup(t),r=await f.call('/api/v4/terminal');assert.equal(r.data.catalog.length,3);assert.equal(r.data.catalog.find(v=>v.id==='short_term_v1').mode,'Shadow');assert.equal(r.data.catalog.find(v=>v.id==='short_term_v1').independentAccount,false);assert.equal((await f.call('/api/v4/accounts',{strategyType:'short_term_v1'})).code,400);for(const strategyType of ['trend_only_v3','compound_4h_v1']){const created=await f.call('/api/v4/accounts',{strategyType,name:'V4 test'});assert.equal(created.code,200,created.text);const status=await f.call('/api/v4/terminal?id='+created.data.id);assert.equal(status.data.account.strategyType,strategyType);assert.equal(status.data.account.tradeMode,'simulation');assert.equal(status.data.overview.health.running,false);assert.equal(status.data.account.hasApiKey,false);}});
test('V4旧4H链接认证跳转保留有效账户ID，不创建或启动账户',async t=>{const f=setup(t),before=vm.runInContext('config.accounts.length',f.ctx);const r=await f.call('/compound.html?id=legacy');assert.equal(r.code,302);assert.equal(r.headers.Location,'/safety-console.html?account=legacy#strategies');assert.equal((await f.call('/compound.html?id=missing')).headers.Location,'/safety-console.html#strategies');assert.match((await f.call('/compound.html?id=legacy',undefined,false)).headers.Location,/login/);assert.equal(vm.runInContext('config.accounts.length',f.ctx),before);assert.equal(vm.runInContext('stateMap.legacy.running',f.ctx),false);});
test('V4旧账户有仓位或订单时不能迁移，未知订单仍保留',async t=>{for(const kind of ['position','pending','exit','shadow']){const f=setup(t);vm.runInContext(kind==='position'?'stateMap.legacy.positionQty=1':kind==='pending'?'trendRuntime.get(config.accounts[0]).pendingOrder={status:"unknown_order_state"}':kind==='exit'?'stateMap.legacy.smartExitSignalTime=Date.now()':'trendRuntime.get(config.accounts[0]).shortTermBooks={x:{position:{positionSize:1}}}',f.ctx);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400,kind);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');}});
test('V4显式迁移与回滚保留旧历史、参数和账本，产生私有审计',async t=>{const f=setup(t);vm.runInContext('stateMap.legacy.simBalance=10008;stateMap.legacy.profitHistory=[{strategyVersion:"classic",netPnl:8,id:"old-trade"}];trendRuntime.get(config.accounts[0]).simBalance=10008',f.ctx);assert.equal((await f.call('/api/v4/migrate',{target:'trend_only_v3'})).code,400);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,200,r.text);assert.ok(r.data.migrationId);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'trend_only_v3');assert.equal(vm.runInContext('trendRuntime.get(config.accounts[0]).simBalance',f.ctx),10008);const history=await f.call('/api/v4/history?id=legacy');assert.equal(history.data.items[0].strategyVersion,'classic');assert.equal(history.data.items[0].netPnl,8);const rollback=await f.call('/api/v4/migrate/rollback',{id:'legacy',migrationId:r.data.migrationId,confirm:true});assert.equal(rollback.code,200,rollback.text);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');assert.equal(vm.runInContext('stateMap.legacy.profitHistory[0].netPnl',f.ctx),8);assert.ok(fs.existsSync(path.join(f.directory,'backups/v4-migrations',r.data.migrationId+'.json')));});
test('V4迁移不得绕过风险锁或无法核验的Live挂单',async t=>{for(const kind of ['risk','live']){const f=setup(t);vm.runInContext(kind==='risk'?'trendRuntime.get(config.accounts[0]).riskLock=true':'Object.assign(config.accounts[0],{tradeMode:"live",simulationEnabled:false})',f.ctx);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400,kind);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');if(kind==='risk')assert.equal(vm.runInContext('trendRuntime.get(config.accounts[0]).riskLock',f.ctx),true);}});
test('V4历史按账户策略样本过滤，缺失净值不假装为0',async t=>{const f=setup(t);vm.runInContext('stateMap.legacy.profitHistory=[{id:"old",pnl:5,exitTime:1},{strategyVersion:"trend_only_v3",netPnl:2,netR:1,paper:true,exitTime:2},{strategyVersion:"short_term_v1",sampleType:"shadow",netPnl:-1,netR:-1,exitTime:3}]',f.ctx);const all=await f.call('/api/v4/history?id=legacy');assert.equal(all.data.total,3);assert.equal(all.data.summary.comparable,false);assert.equal(all.data.items[2].netPnl,null);const paper=await f.call('/api/v4/history?id=legacy&strategy=trend_only_v3&sample=paper');assert.equal(paper.data.total,1);assert.equal(paper.data.summary.netPnl,2);assert.equal((await f.call('/api/v4/history?from=bad')).code,400);assert.equal((await f.call('/api/v4/terminal?id=missing')).code,404);});
test('V4配置和人工退出需服务端校验，暂停不清除持仓',async t=>{const f=setup(t),id=(await f.call('/api/v4/accounts',{strategyType:'compound_4h_v1'})).data.id;assert.equal((await f.call('/api/v4/config',{id,config:{maxAdds:4}})).code,400);assert.equal((await f.call('/api/v4/control',{id,action:'close'})).code,400);await f.call('/api/v4/control',{id,action:'start'});assert.equal((await f.call('/api/v4/config',{id,config:{}})).code,400);const paused=await f.call('/api/v4/control',{id,action:'pause'});assert.equal(paused.code,200);assert.match(paused.data.message,/已有持仓继续接受风险保护/);assert.equal((await f.call('/api/v4/control',{id,action:'start',expectedStrategy:'trend_only_v3'})).code,400);});
test('V4读取状态和切换标签不产生订单，策略参数不被自动迁移',async t=>{const f=setup(t),before=vm.runInContext('JSON.stringify(config)',f.ctx);for(const route of ['terminal','history','analysis'])assert.equal((await f.call('/api/v4/'+route)).code,200);assert.equal(vm.runInContext('JSON.stringify(config)',f.ctx),before);assert.equal(vm.runInContext('stateMap.legacy.positionQty',f.ctx),0);assert.equal(vm.runInContext('simulationOrdersMap.legacy?.length||0',f.ctx),0);});
test('V4 Paper残留委托数量或未知订单禁止迁移，完整结算才允许',async t=>{for(const orders of [[{status:"FILLED",size:1,orderSide:"buy",symbol:"ETH"}],[{status:"PENDING",size:1,orderSide:"buy",symbol:"ETH"}]]){const f=setup(t);f.ctx.fixtureOrders=orders;vm.runInContext('simulationOrdersMap.legacy=fixtureOrders',f.ctx);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400);assert.equal((await f.call('/api/v4/terminal')).data.overview.policy.busy,true);}const P=require('../terminal/policy');assert.equal(P.ledgerReview([{status:"FILLED",size:1,orderSide:"buy",symbol:"ETH",positionSide:"long"},{status:"FILLED",size:1,orderSide:"sell",symbol:"ETH",positionSide:"long"}]).unsettled,false);assert.equal(P.ledgerReview(Array(1000).fill({status:"CANCELLED"})).unknown,true);});

test('旧账户诊断逐字段返回，已配对历史成交逻辑归档且读取无写入',async t=>{
 const f=setup(t);vm.runInContext('simulationOrdersMap.legacy=[{id:"open",status:"FILLED",symbol:"ETH",positionSide:"short",orderSide:"sell",size:1},{id:"close",status:"FILLED",symbol:"ETH",positionSide:"short",orderSide:"buy",size:1}];stateMap.legacy.legacyLedgerBlocked=true;stateMap.legacy.lastError="历史超时已恢复"',f.ctx);
 const before=vm.runInContext('JSON.stringify({config,simulationOrdersMap})',f.ctx);
 assert.equal((await f.call('/api/v4/legacy-diagnostics',undefined,false)).code,401);
 const r=await f.call('/api/v4/legacy-diagnostics?id=legacy&all=true');assert.equal(r.code,200);const v=r.data.items[0];assert.equal(v.migrationEligible,true);assert.equal(v.ledger.archivedRecordCount,2);assert.equal(v.checks.find(c=>c.field==='historicalRisk').value.lastError,'历史超时已恢复');
 for(const field of ['strategyType','running','tickRunning','positionQty','realPositionSize','pendingOrder','placingOrder','legacyLedgerBlocked','smartExitPending','trendRuntime.position','trendRuntime.pendingOrder','riskLock','paperEquity'])assert.ok(v.checks.some(c=>c.field===field),field);
 assert.equal(vm.runInContext('JSON.stringify({config,simulationOrdersMap})',f.ctx),before);const migrated=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(migrated.code,200,migrated.text);assert.equal(vm.runInContext('simulationOrdersMap.legacy.length',f.ctx),2);assert.equal(vm.runInContext('stateMap.legacy.running',f.ctx),false);
});

test('缺字段、重复成交、截断、残余成交与未知状态分别给出可审计原因',()=>{
 const {ledgerReview}=require('../terminal/legacy-review'),fill={id:'one',status:'FILLED',symbol:'BTC',positionSide:'long',size:1,orderSide:'buy'};
 for(const [rows,code]of [[[{}],'ORDER_UNCONFIRMED'],[[{...fill,size:undefined}],'FILL_FIELDS_MISSING'],[[fill,fill],'DUPLICATE_ORDER'],[Array(1000).fill({status:'CANCELLED'}),'LEDGER_TRUNCATED'],[[{status:'CANCELLED',filledQty:.2}],'PARTIAL_TERMINAL_ORDER']]){const r=ledgerReview(rows);assert.equal(r.unsettled,true);assert.ok(r.issues.some(v=>v.code===code),code);}
 const residual=ledgerReview([fill]);assert.equal(residual.residuals['BTC:long'],1);assert.equal(residual.unknown,false);
 const rounded=ledgerReview([{...fill,size:1.000000004},{...fill,id:'two',size:1,orderSide:'sell'}]);assert.equal(rounded.unsettled,false);assert.equal(rounded.archivedRecordCount,2);
 assert.equal(ledgerReview([{...fill,platform:'binance',quoteAsset:'USDT'},{...fill,id:'other',platform:'binance',quoteAsset:'USDC',orderSide:'sell'}]).unsettled,true);
});

test('负向持仓、执行锁和风险冷却不能通过迁移绕过',async t=>{
 for(const expression of ['stateMap.legacy.realPositionSize=-2','stateMap.legacy.placingOrder=true','stateMap.legacy.riskLock=true','trendRuntime.get(config.accounts[0]).pauseUntil=Date.now()+60000']){const f=setup(t);vm.runInContext(expression,f.ctx);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400,expression);assert.ok(r.data.diagnostics.blockers.length);}
});

test('Paper资金权益与历史不一致时拒绝迁移，不重置利润',async t=>{
 const f=setup(t);vm.runInContext('stateMap.legacy.profitHistory=[{id:"old",netPnl:42}]',f.ctx);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400);assert.ok(r.data.diagnostics.blockers.some(v=>v.field==='paperEquityReconciliation'));assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');assert.equal(vm.runInContext('stateMap.legacy.profitHistory[0].netPnl',f.ctx),42);
});

test('模拟账本源文件损坏或缺少账户时，不把空数组回退当作结算证明',async t=>{
 for(const data of ['{invalid','{}']){const f=setup(t);fs.writeFileSync(path.join(f.directory,'simulation_orders.json'),data);const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400);assert.ok(r.data.diagnostics.blockers.some(v=>v.field==='simulationLedgerSource'));assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');}
});

test('Live原生核验检查全部市场，未知字段和真实残单失败关闭',()=>{
 const {verifyFlat}=require('../terminal/native-review');assert.equal(verifyFlat('hyperliquid',[{position:{coin:'BTC',szi:'0'}}],[]).verified,true);
 for(const [p,pos,orders]of [['hyperliquid',[{position:{coin:'OTHER',szi:'-1'}}],[]],['binance',[{positionAmt:'0'}],[{status:'NEW'}]],['extended',[{size:null}],[]],['hyperliquid',undefined,[]],['binance',[{}],[]]])assert.throws(()=>verifyFlat(p,pos,orders));
});

test('迁移后历史原地变更或新增风险锁时拒绝回滚',async t=>{
 for(const change of ['stateMap.legacy.profitHistory[0].netPnl=9','trendRuntime.get(config.accounts[0]).riskLock=true']){const f=setup(t);vm.runInContext('stateMap.legacy.simBalance=10008;stateMap.legacy.profitHistory=[{id:"old",netPnl:8}]',f.ctx);const m=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(m.code,200,m.text);vm.runInContext(change,f.ctx);assert.equal((await f.call('/api/v4/migrate/rollback',{id:'legacy',migrationId:m.data.migrationId,confirm:true})).code,400);}
});

test('迁移配置写入失败恢复完整旧运行时，不保留新引擎字段',async t=>{
 const f=setup(t);const before=vm.runInContext('JSON.stringify(trendRuntime.get(config.accounts[0]))',f.ctx);vm.runInContext('const originalSaveConfig=saveConfig;let failOnce=true;saveConfig=function(c){if(failOnce){failOnce=false;throw Error("injected save failure");}return originalSaveConfig(c);}',f.ctx);
 assert.equal((await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true})).code,400);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');assert.equal(vm.runInContext('JSON.stringify(trendRuntime.get(config.accounts[0]))',f.ctx),before);const audit=JSON.parse(fs.readFileSync(path.join(f.directory,'backups/v4-migrations',fs.readdirSync(path.join(f.directory,'backups/v4-migrations'))[0])));assert.equal(audit.phase,'FAILED');
});

test('兼容迁移不能同时改写账户ID或初始资金基数',async t=>{
 for(const change of [{id:'replaced'},{simulationBalance:20000}]){const f=setup(t);const r=await f.call('/api/config',{strategyType:'trend_only_v3',trendOnlyConfig:{},...change});assert.equal(r.code,400,r.text);assert.equal(vm.runInContext('config.accounts[0].id',f.ctx),'legacy');assert.equal(vm.runInContext('config.accounts[0].simulationBalance',f.ctx),10000);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');}
});

test('V4旧策略只能reduce-only，未知策略任何订单均拒绝',()=>{const P=require('../terminal/policy');for(const strategyType of P.LEGACY){assert.throws(()=>P.assertEntry({strategyType}),/LEGACY_RESTRICTED/);assert.doesNotThrow(()=>P.assertEntry({strategyType},true));}assert.throws(()=>P.assertEntry({strategyType:'unknown'},true),/UNSUPPORTED/);});

test('V4分析拒绝跨实验混算并尊重样本类型与时间范围',async t=>{const f=setup(t),id=(await f.call('/api/v4/accounts',{strategyType:'trend_only_v3'})).data.id;assert.equal((await f.call('/api/v4/analysis?id='+id+'&experiment=all')).code,400);const shadow=await f.call('/api/v4/analysis?id='+id+'&sample=shadow&hours=24');assert.equal(shadow.code,200,shadow.text);assert.equal(shadow.data.data.decisions72h,null);const exact=await f.call('/api/v4/analysis?id='+id+'&experiment=isolated-test&revision=test-revision&hash=test-hash');assert.equal(exact.code,200,exact.text);assert.equal(exact.data.data.scope.experimentId,'isolated-test');assert.equal(exact.data.data.scope.configHash,'test-hash');});

test('兼容接口不接受迁移声明或confirm伪装；合格Paper只走正式入口',async t=>{for(const route of ['/api/config','/api/trend-only/config']){const f=setup(t),r=await f.call(route,{accountId:'legacy',strategyType:'trend_only_v3',confirm:true,entryPoint:'formal',trendOnlyConfig:{},config:{}});assert.equal(r.code,400);assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(fs.existsSync(path.join(f.directory,'backups/v4-migrations')),false);await migrate(f);const files=fs.readdirSync(path.join(f.directory,'backups/v4-migrations'));assert.equal(files.length,1);assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,'backups/v4-migrations',files[0]))).phase,'COMPLETED');}});

const compatibilityRoutes=['/api/config','/api/trend-only/config','/api/v4/config'];
function financialSnapshot(f){return vm.runInContext('JSON.stringify({config,historyMap,simulationOrdersMap,smartRuntimeMap,runtime:trendRuntime.get(config.accounts[0]),state:{simBalance:stateMap.legacy.simBalance,simRealizedPnl:stateMap.legacy.simRealizedPnl,positionQty:stateMap.legacy.positionQty,smartExitPending:stateMap.legacy.smartExitPending,smartExitSignalTime:stateMap.legacy.smartExitSignalTime,smartOrderIds:stateMap.legacy.smartOrderIds,smartRiskOff:stateMap.legacy.smartRiskOff}})',f.ctx);}
function configRequest(type){return{id:'legacy',accountId:'legacy',strategyType:type,config:{},trendOnlyConfig:{}};}

test('全部旧策略及兼容接口拒绝V1/V2/V3或旧策略跳板切换，资金与运行时不变',async t=>{
 for(const source of ['classic','smart_regime_v1','trend_only_v1','trend_only_v2'])for(const route of compatibilityRoutes)for(const target of ['classic','trend_only_v1','trend_only_v2','trend_only_v3']){
  const f=setup(t);if(source.startsWith('trend_only_'))seedLegacy(f,source.slice(-2));else vm.runInContext('config.accounts[0].strategyType='+JSON.stringify(source)+';saveConfig(config)',f.ctx);
  vm.runInContext('stateMap.legacy.simBalance=10008;stateMap.legacy.simRealizedPnl=8;stateMap.legacy.smartExitPending={phase:"checking"};stateMap.legacy.smartOrderIds=["keep"];smartRuntimeMap.legacy={simBalance:10008,smartOrderIds:["keep"]};stateMap.legacy.profitHistory=[{netPnl:8,id:"preserved"}]',f.ctx);
  const before=financialSnapshot(f),disk=fs.readFileSync(path.join(f.directory,'config.json'),'utf8'),r=await f.call(route,configRequest(target));assert.equal(r.code,400,source+route+target);assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(financialSnapshot(f),before);assert.equal(fs.readFileSync(path.join(f.directory,'config.json'),'utf8'),disk);assert.equal(fs.existsSync(path.join(f.directory,'backups/v4-migrations')),false);
 }
});

test('残差或缺失净盈亏时，正式及全部兼容接口均拒绝迁移且保留证据',async t=>{
 for(const fault of ['residual','missingNet'])for(const route of [...compatibilityRoutes,'/api/v4/migrate']){
  const f=setup(t);vm.runInContext(fault==='residual'?'simulationOrdersMap.legacy=[{id:"residual",status:"FILLED",symbol:"ETH",positionSide:"long",orderSide:"buy",size:1}]':'stateMap.legacy.profitHistory=[{id:"missing-net",pnl:8}];stateMap.legacy.simBalance=10008',f.ctx);
  const before=financialSnapshot(f),r=await f.call(route,route==='/api/v4/migrate'?{id:'legacy',target:'trend_only_v3',confirm:true}:configRequest('trend_only_v3'));assert.equal(r.code,400,r.text);if(route==='/api/v4/migrate')assert.ok(r.data.diagnostics.blockers.some(v=>v.field===(fault==='residual'?'simulationLedger':'paperEquityReconciliation')));else assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(financialSnapshot(f),before);
 }
});

test('旧Live通过任何配置或迁移入口均不能静默转Paper，reduce-only保护权限保留',async t=>{
 for(const route of [...compatibilityRoutes,'/api/v4/migrate']){const f=setup(t);vm.runInContext('Object.assign(config.accounts[0],{strategyType:"smart_regime_v1",tradeMode:"live",simulationEnabled:false});saveConfig(config);stateMap.legacy.positionQty=-.0001;stateMap.legacy.smartRiskOff=true',f.ctx);const before=financialSnapshot(f),r=await f.call(route,{...configRequest('trend_only_v3'),target:'trend_only_v3',confirm:true,tradeMode:'simulation',simulationEnabled:true});assert.equal(r.code,400);assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(financialSnapshot(f),before);}
 const P=require('../terminal/policy');for(const strategyType of P.LEGACY){assert.doesNotThrow(()=>P.assertEntry({strategyType,tradeMode:'live'},true));assert.throws(()=>P.assertEntry({strategyType,tradeMode:'live'},false),/LEGACY_RESTRICTED/);}
});

test('旧账户不能单独经兼容接口改资金身份币种或交易模式来绕过正式迁移',async t=>{
 for(const route of compatibilityRoutes)for(const next of [{simulationBalance:1},{symbol:'BTC'},{tradeMode:'live',simulationEnabled:false},{id:'replacement'},{strategyType:'smart_regime_v1'}]){const f=setup(t),before=financialSnapshot(f);const r=await f.call(route,{accountId:'legacy',config:{},...next});assert.equal(r.code,400);assert.equal(financialSnapshot(f),before);}
});

test('已正式迁移V3可正常配置，各入口均保留历史权益且不能降级或开启Live',async t=>{
 for(const route of compatibilityRoutes){const f=setup(t);vm.runInContext('stateMap.legacy.simBalance=10008;stateMap.legacy.profitHistory=[{id:"prior-profit",netPnl:8}]',f.ctx);await migrate(f);const original=vm.runInContext('JSON.stringify({orders:simulationOrdersMap.legacy,history:stateMap.legacy.profitHistory,equity:trendRuntime.get(config.accounts[0]).simBalance})',f.ctx);
  const r=await f.call(route,{...configRequest('trend_only_v3'),name:'updated',config:{riskPerTrade:.005},trendOnlyConfig:{riskPerTrade:.005}});assert.equal(r.code,200,r.text);assert.equal(vm.runInContext('config.accounts[0].trendOnlyConfig.riskPerTrade',f.ctx),.005);assert.equal(vm.runInContext('JSON.stringify({orders:simulationOrdersMap.legacy,history:stateMap.legacy.profitHistory,equity:trendRuntime.get(config.accounts[0]).simBalance})',f.ctx),original);
  for(const change of [{strategyType:'trend_only_v2'},{strategyType:null},{strategyType:''},{strategyType:'unknown'},{strategyType:'short_term_v1'},{tradeMode:'live'},{simulationEnabled:false}]){assert.equal((await f.call(route,{...configRequest('trend_only_v3'),...change})).code,400);assert.equal(vm.runInContext('config.accounts[0].tradeMode',f.ctx),'simulation');assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'trend_only_v3');}
 }
});

test('迁移服务自身先校验目标和入口，不会对V1/V2目标返回null',async()=>{
 const M=require('../terminal/migration-audit');for(const strategyType of ['classic','smart_regime_v1','trend_only_v1','trend_only_v2'])for(const nextType of ['classic','trend_only_v1','trend_only_v2','trend_only_v3'])await assert.rejects(M.prepare({account:{strategyType},nextType}),/LEGACY_MIGRATION_REQUIRED/);
});

test('配置迁移被拒后，全部旧Live引擎仍可走原生reduce-only保护退出',async t=>{
 for(const strategyType of ['classic','smart_regime_v1','trend_only_v1','trend_only_v2']){const f=setup(t);f.ctx.liveType=strategyType;vm.runInContext('Object.assign(config.accounts[0],{strategyType:liveType,tradeMode:"live",simulationEnabled:false});saveConfig(config);getHlAssetMeta=async()=>({asset:0,meta:{szDecimals:4}});let protectiveOrders=[];createHlExchangeClient=()=>({order:async payload=>{protectiveOrders.push(payload);return{status:"ok",response:{data:{statuses:[{filled:{totalSz:"1",avgPx:"2500",oid:"mock-protective"}}]}}};}})',f.ctx);
  assert.equal((await f.call('/api/config',{strategyType:'classic',simulationEnabled:true,tradeMode:'simulation'})).code,400);
  const order=await vm.runInContext('placeHyperliquidOrder({account:config.accounts[0],symbol:"ETH",side:"sell",size:1,price:2500,reduceOnly:true})',f.ctx);assert.equal(order.reduceOnly,true);assert.equal(order.size,1);assert.equal(vm.runInContext('protectiveOrders[0].orders[0].r',f.ctx),true);
  await assert.rejects(vm.runInContext('placeHyperliquidOrder({account:config.accounts[0],symbol:"ETH",side:"buy",size:1,price:2500,reduceOnly:false})',f.ctx),/LEGACY_RESTRICTED/);assert.equal(vm.runInContext('protectiveOrders.length',f.ctx),1);
 }
});

test('趋势状态接口不可改写旧策略持仓',async t=>{const f=setup(t);vm.runInContext('stateMap.legacy.positionQty=2;stateMap.legacy.entryPrice=100',f.ctx);const r=await f.call('/api/trend-only');assert.equal(r.code,200);assert.equal(r.data.active,false);assert.equal(vm.runInContext('stateMap.legacy.positionQty',f.ctx),2);});
test('未登录不能读取或确认 Live',async t=>{const f=setup(t);assert.equal((await f.call('/api/trend-only',undefined,false)).code,401);assert.equal((await f.call('/api/trend-only/confirm',{confirmLive:true},false)).code,401);});

test('Short-Term authenticated API is isolated Shadow and configuration cannot enable Live',async t=>{
 const f=setup(t);await migrate(f);
 assert.equal((await f.call('/api/trend-only/short-term',undefined,false)).code,401);
 const save=await f.call('/api/trend-only/short-term/config',{id:'legacy',config:{enabled:true,allowLive:true,entryModes:['momentum_breakout'],riskPerTrade:.0025}});assert.equal(save.code,200);assert.equal(save.data.config.allowLive,false);assert.equal(save.data.orderPermission,false);
 const status=await f.call('/api/trend-only/short-term');assert.equal(status.code,200);assert.equal(status.data.strategyVersion,'short_term_v1');assert.equal(status.data.sampleType,'shadow');assert.equal(status.data.summary.trades,0);
 const publicText=JSON.stringify((await f.call('/api/public/status',undefined,false)).data);assert.equal(publicText.includes('shortTermBooks'),false);assert.equal(publicText.includes('shortTermConfig'),false);
});

test('Short-Term occupied Shadow book prevents market changes through ordinary config',async t=>{
 const f=setup(t);await migrate(f);
 vm.runInContext('trendRuntime.get(config.accounts[0]).shortTermBooks={occupied:{position:{positionSize:1}}}',f.ctx);
 const changed=await f.call('/api/config',{symbol:'BTC'});assert.equal(changed.code,400);assert.match(changed.data.error,/Shadow/);assert.equal(vm.runInContext('config.accounts[0].symbol',f.ctx),'ETH');
 const blocked=await f.call('/api/trend-only/short-term/config',{id:'legacy',config:{enabled:false}});
 // The independent endpoint must also check historical occupied books, not only the current hash.
 assert.equal(blocked.code,400);
});
test('4H Compound creates an isolated stopped credential-free Paper account without touching old history',async t=>{
 const f=setup(t),before=vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx);
 assert.equal((await f.call('/api/compound/create',{},false)).code,401);
 const r=await f.call('/api/compound/create',{name:'4H test',config:{allowLive:true}});assert.equal(r.code,200);const id=r.data.id;
 assert.equal(vm.runInContext('JSON.stringify(config.accounts[0])',f.ctx),before);
 const status=await f.call('/api/compound/status?id='+id);assert.equal(status.code,200);assert.equal(status.data.account.strategyType,'compound_4h_v1');assert.equal(status.data.running,false);assert.equal(status.data.config.allowLive,false);assert.equal(status.data.book.equity,10000);assert.equal(status.data.history.length,0);assert.equal(status.data.account.hasPrivateKey,false);assert.equal(status.data.account.hasApiKey,false);assert.equal(status.data.statistics.netPnl,null);
 assert.equal((await f.call('/api/compound/status?id='+id,undefined,false)).code,401);
});
test('4H generic start/manual/reset/config routes never fall through to classic execution',async t=>{
 const f=setup(t),r=await f.call('/api/compound/create',{}),id=r.data.id;await f.call('/api/account/select',{id});
 assert.equal((await f.call('/api/manual-order',{amountU:100})).code,400);assert.equal((await f.call('/api/reset',{})).code,400);
 assert.equal((await f.call('/api/config',{tradeMode:'live'})).code,400);
 assert.equal((await f.call('/api/trend-only/config',{accountId:id,strategyType:'trend_only_v3',config:{}})).code,400);
 const start=await f.call('/api/start',{});assert.equal(start.code,200);assert.equal(start.data.strategyType,'compound_4h_v1');await f.call('/api/stop',{});
 vm.runInContext(`config.accounts.find(a=>a.id==='${id}').tradeMode='live';config.accounts.find(a=>a.id==='${id}').simulationEnabled=false`,f.ctx);
 assert.notEqual((await f.call('/api/start',{})).code,200);
});
test('4H cannot be enabled by reusing an old strategy account and risk/parameter bypasses fail closed',async t=>{
 const f=setup(t);assert.equal((await f.call('/api/config',{strategyType:'compound_4h_v1'})).code,400);
 assert.equal((await f.call('/api/compound/create',{config:{riskPerCycle:.5}})).code,400);
 const id=(await f.call('/api/compound/create',{})).data.id;assert.equal((await f.call('/api/compound/config',{id,config:{initialEquity:20000}})).code,400);
 await f.call('/api/compound/start',{id});assert.equal((await f.call('/api/compound/config',{id,config:{}})).code,400);await f.call('/api/compound/stop',{id});
 assert.equal((await f.call('/api/compound/config',{id,config:{maxAdds:4}})).code,400);
});
test('analysis time filters exclude undated legacy rows only when an explicit window is requested',async t=>{
 const f=setup(t);await migrate(f);
 vm.runInContext(`const scopeForTime=v3Scope(TrendOnlyV3.normalizeConfig(config.accounts[0].trendOnlyConfig));stateMap.legacy.profitHistory=[{...scopeForTime,netPnl:2,netR:1,exitTime:Date.now()-1000},{...scopeForTime,netPnl:3,netR:1,exitTime:1000}]`,f.ctx);
 const r=await f.call('/api/trend-only/analytics?from='+String(Date.now()-5000));assert.equal(r.data.summary.trades,1);assert.equal(r.data.summary.netPnl,2);assert.equal((await f.call('/api/trend-only/analytics?from=bad')).code,400);
});
test('省略策略不再默认升级V2，必须进入正式迁移',async t=>{const f=setup(t),r=await f.call('/api/trend-only/config',{accountId:'legacy',config:{}});assert.equal(r.code,400);assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'classic');});
test('退役的一键V1升级V2接口被拒绝，历史V1账户状态保留',async t=>{const f=setup(t);seedLegacy(f,'v1');const before=vm.runInContext('JSON.stringify(config)',f.ctx);const r=await f.call('/api/trend-only/config',{accountId:'legacy',strategyType:'trend_only_v2',config:{}});assert.equal(r.code,400);assert.match(r.data.error,/LEGACY_MIGRATION_REQUIRED/);assert.equal(vm.runInContext('JSON.stringify(config)',f.ctx),before);});
test('历史V2计算模块保留CHOP兼容性，但不开放旧配置写入口',()=>{const c=require('../trend_only_v2').normalizeConfig({chopTransitionMax:52,maxChopToTrade:1});assert.equal(c.chopTransitionMax,52);assert.equal(Object.hasOwn(c,'maxChopToTrade'),false);});
test('/api/status 保留历史V2统一执行状态与原因',async t=>{const f=setup(t);seedLegacy(f,'v2');const r=await f.call('/api/status');assert.equal(r.code,200);assert.equal(r.data.state.trendOnly.executionState,'MONITOR_STOPPED');assert.match(r.data.state.trendOnly.executionReason,/停止/);});
test('Trend Only 异常后下一轮成功会清除 activeError 并保留最近错误',async t=>{
 const f=setup(t);seedLegacy(f,'v2');
 await vm.runInContext('(async()=>{trendRuntime.tick=async()=>{throw Error("candles API timeout")};await tickAccount(config.accounts[0])})()',f.ctx);
 let r=await f.call('/api/status');assert.equal(r.data.state.activeError,'candles API timeout');assert.equal(r.data.state.lastError,'candles API timeout');assert.ok(r.data.state.lastErrorAt>0);assert.equal(r.data.state.health.status,'error');
 await vm.runInContext('(async()=>{trendRuntime.tick=async(_acc,st)=>{st.lastAction="趋势有效，等待延续结构确认"};await tickAccount(config.accounts[0])})()',f.ctx);
 r=await f.call('/api/status');assert.equal(r.data.state.activeError,'');assert.equal(r.data.state.lastError,'candles API timeout');assert.equal(r.data.state.health.status,'healthy');
});
test('health 优先区分 riskLock、当前异常与已恢复历史错误',async t=>{
 const f=setup(t);seedLegacy(f,'v2');
 vm.runInContext('Object.assign(stateMap.legacy,{activeError:"",lastError:"历史超时",lastErrorAt:123});Object.assign(trendRuntime.get(config.accounts[0]),{riskLock:false,riskLockReason:""})',f.ctx);
 let r=await f.call('/api/status');assert.equal(r.data.state.health.status,'healthy');assert.equal(r.data.state.health.lastError,'历史超时');
 vm.runInContext('Object.assign(trendRuntime.get(config.accounts[0]),{riskLock:true,riskLockReason:"保护止损失败"})',f.ctx);
 r=await f.call('/api/status');assert.equal(r.data.state.health.status,'risk_locked');assert.equal(r.data.state.health.riskLock,true);assert.equal(r.data.state.health.riskLockReason,'保护止损失败');
});
test('classic 成功 tick 清除当前异常但不破坏历史错误',async t=>{
 const f=setup(t);vm.runInContext('Object.assign(stateMap.legacy,{activeError:"旧的当前错误",lastError:"历史错误",lastErrorAt:123});getMarketPrice=async()=>2500',f.ctx);
 await vm.runInContext('tickAccount(config.accounts[0])',f.ctx);
 const r=await f.call('/api/status');assert.equal(r.data.state.activeError,'');assert.equal(r.data.state.lastError,'历史错误');assert.equal(r.data.state.health.status,'healthy');
});
test('历史接口标记旧记录并可靠推导持仓时长',async t=>{const f=setup(t);vm.runInContext('stateMap.legacy.profitHistory=[{time:new Date(1600000).toISOString(),entryTime:1000000,exitTime:1600000,symbol:"ETH",side:"long",entryPrice:100,exitPrice:101,pnl:1,netPnl:0.8,tradingFee:0.2}]',f.ctx);const r=await f.call('/api/profit-history?id=legacy');assert.equal(r.code,200);assert.equal(r.data.items[0].legacyRecord,true);assert.equal(r.data.items[0].holdingDurationMs,600000);assert.equal(r.data.items[0].netPnl,0.8);assert.equal(r.data.items[0].maximumAdverseExcursion,undefined);});
test('Extended Live + Trend Only V2 启动返回明确禁用原因',async t=>{const f=setup(t);vm.runInContext('Object.assign(config.accounts[0],{strategyType:"trend_only_v2",strategyMode:"Trend Only V2",platform:"extended",tradeMode:"live",simulationEnabled:false,trendOnlyConfig:require("./trend_only_v2").normalizeConfig({})})',f.ctx);const r=await f.call('/api/start',{});assert.equal(r.code,400);assert.match(r.data.error,/Extended Live 趋势下单暂未开放/);assert.equal(r.data.message,r.data.error);});
test('运行中禁止切换或修改趋势模式',async t=>{const f=setup(t);vm.runInContext('config.accounts[0].running=true;stateMap.legacy.running=true',f.ctx);const r=await f.call('/api/trend-only/config',{accountId:'legacy',config:{}});assert.equal(r.code,400);});
test('普通重置与手动下单不能绕过趋势状态',async t=>{const f=setup(t);await migrate(f);assert.equal((await f.call('/api/reset',{})).code,400);assert.equal((await f.call('/api/manual-order',{size:1})).code,500);});
test('跨账户或过期确认拒绝',async t=>{const f=setup(t);await migrate(f);assert.equal((await f.call('/api/trend-only/confirm',{accountId:'other',confirmLive:true})).code,400);assert.equal((await f.call('/api/trend-only/confirm',{accountId:'legacy',confirmLive:true})).code,400);});
test('/api/status、/api/mobile-status 与 /api/config 不返回完整密钥',async t=>{
 const f=setup(t);
 for(const endpoint of ['/api/status','/api/mobile-status']){
  const r=await f.call(endpoint);
  const text=JSON.stringify(r.data);
  assert.equal(r.code,200);
  assert.equal(text.includes('privateKey'),false);
  assert.equal(text.includes('apiSecret'),false);
  assert.equal(text.includes('starkPrivateKey'),false);
  assert.equal(r.data.config.hasPrivateKey,true);
  assert.equal(r.data.config.hasApiSecret,true);
  assert.equal(r.data.config.hasStarkPrivateKey,true);
 }
 const saved=await f.call('/api/config',{name:'legacy-safe',platform:'hyperliquid',symbol:'ETH',quoteAsset:'USDC',side:'long',tradeMode:'simulation',simulationEnabled:true,privateKey:'',apiSecret:'',starkPrivateKey:'',leverage:5,baseAmount:100,addAmount:100,takeProfit:.01,addTrigger:.01,maxAdds:2,interval:15000});
 const text=JSON.stringify(saved.data);
 assert.equal(saved.code,400,text);assert.match(saved.data.error,/LEGACY_MIGRATION_REQUIRED/);
 assert.equal(text.includes('privateKey'),false);
 assert.equal(text.includes('apiSecret'),false);
 assert.equal(text.includes('starkPrivateKey'),false);
});
test('密钥输入为空时保存配置不会清空旧密钥',async t=>{
 const f=setup(t);await migrate(f);
 const before=vm.runInContext('config.accounts[0].privateKey',f.ctx);
 await f.call('/api/config',{name:'legacy',platform:'hyperliquid',symbol:'ETH',quoteAsset:'USDC',side:'long',tradeMode:'simulation',simulationEnabled:true,privateKey:'',apiKey:'',apiSecret:'',starkPrivateKey:'',publicKey:'',vault:'',leverage:5,baseAmount:100,addAmount:100,takeProfit:.01,addTrigger:.01,maxAdds:2,interval:15000});
 assert.equal(vm.runInContext('config.accounts[0].privateKey',f.ctx),before);
 assert.equal(vm.runInContext('config.accounts[0].apiSecret',f.ctx),'secret');
});
test('静态路由禁止访问 public 目录外文件',async t=>{
 const f=setup(t);
 assert.equal((await f.call('/../auth.json')).code,403);
 assert.equal((await f.call('/../config.json')).code,403);
});
test('批量启动跳过 Trend Only 并返回明确原因',async t=>{
 const f=setup(t);
 await migrate(f);
 const r=await f.call('/api/start-all',{});
 assert.equal(r.code,200,JSON.stringify(r.data));
 assert.equal(r.data.successCount,0);
 assert.equal(r.data.skippedCount,1);
 assert.match(r.data.skipped[0].reason,/Trend Only V3/);
});
test('/api/public/status 对 Trend Only 内部 journal 与订单字段严格脱敏',async t=>{
 const f=setup(t);seedLegacy(f,'v2');
 vm.runInContext('Object.assign(trendRuntime.get(config.accounts[0]),{signalJournal:[{time:1,executionBlocker:"secret"}],stopOrderId:"stop-secret",riskLockReason:"risk-secret",trendContext:{internal:true},signal:{regime:"trend",directionRaw:"long",tradeDirection:"long"}})',f.ctx);
 const r=await f.call('/api/public/status?id=legacy',undefined,false),text=JSON.stringify(r.data);
 assert.equal(r.code,200);for(const field of ['signalJournal','stopOrderId','clientOrderId','trendContext','riskLockReason','executionBlocker'])assert.equal(text.includes(field),false,field);
 assert.deepEqual(Object.keys(r.data.state.trendOnly).sort(),['direction','hasPosition','marketStage','marketStatus','nextAction','pnl','roi','running','tradeDirection','updatedAt'].sort());
});
test('/api/status 仅返回 50 条 journal，分页接口可读取完整历史',async t=>{
 const f=setup(t);seedLegacy(f,'v2');
 vm.runInContext('trendRuntime.get(config.accounts[0]).signalJournal=Array.from({length:80},(_,i)=>({time:i+1,finalDecision:i%2?"NO_SIGNAL":"READY_TO_OPEN"}))',f.ctx);
 const status=await f.call('/api/status');assert.equal(status.data.state.trendOnly.signalJournal.length,50);
 const page=await f.call('/api/trend-only/signal-journal?id=legacy&limit=20&offset=50');assert.equal(page.code,200);assert.equal(page.data.total,80);assert.equal(page.data.items.length,20);assert.equal(page.data.items[0].time,30);
 assert.equal((await f.call('/api/trend-only/signal-journal?id=legacy',undefined,false)).code,401);
});
test('旧明文管理员密码首次成功登录后迁移为 scrypt hash，并限制连续失败',async t=>{
 const f=setup(t),ok=await f.call('/api/login',{username:'test',password:'test'},false);assert.equal(ok.code,200);assert.match(ok.headers['Set-Cookie'],/HttpOnly; SameSite=Lax/);
 const migrated=JSON.parse(fs.readFileSync(path.join(f.directory,'auth.json'),'utf8'));assert.match(migrated.passwordHash,/^scrypt\$/);assert.equal('adminPassword'in migrated,false);
 for(let i=0;i<5;i++)assert.equal((await f.call('/api/login',{username:'test',password:'bad'},false)).code,401);
 assert.equal((await f.call('/api/login',{username:'test',password:'bad'},false)).code,429);
});
test('生产环境登录 Cookie 强制 Secure、HttpOnly 与 SameSite=Lax',async t=>{
 const f=setup(t,{NODE_ENV:'production',TRUST_PROXY:'true'}),r=await f.call('/api/login',{username:'test',password:'test'},false);assert.equal(r.code,200);
 assert.match(r.headers['Set-Cookie'],/HttpOnly; SameSite=Lax; Secure/);
});
test('V3 策略分析接口按版本、实验与配置隔离并使用净值统计',async t=>{
 const f=setup(t);const enabled=await migrate(f,{experimentId:'A'});assert.equal(enabled.code,200,JSON.stringify(enabled.data));
 vm.runInContext(`stateMap.legacy.profitHistory=[
  {strategyVersion:'trend_only_v3',experimentId:'A',configHash:'h1',entryMode:'pullback_entry',exitTime:1,netPnl:10,netR:1,tradingFee:1},
  {strategyVersion:'trend_only_v3',experimentId:'A',configHash:'h1',entryMode:'pullback_entry',exitTime:2,netPnl:-5,netR:-.5,tradingFee:1},
  {strategyVersion:'trend_only_v3',experimentId:'B',configHash:'h2',entryMode:'breakout_entry',exitTime:3,netPnl:99,netR:9},
  {strategyVersion:'trend_only_v2',experimentId:'A',configHash:'h1',entryMode:'pullback_entry',exitTime:4,netPnl:99,rMultiple:9}
 ]`,f.ctx);
 const r=await f.call('/api/trend-only/analytics?id=legacy&experimentId=A&configHash=h1&strategyRevision=all');assert.equal(r.code,200,JSON.stringify(r.data));
 assert.equal(r.data.summary.trades,2);assert.equal(r.data.summary.netPnl,5);assert.equal(r.data.summary.avgNetR,.25);assert.equal(r.data.modes.pullback_entry.trades,2);assert.equal(r.data.modes.breakout_entry.trades,0);
 assert.equal((await f.call('/api/trend-only/analytics?id=legacy',undefined,false)).code,401);
});
test('V3 Post Exit 更新按凭证键合并，不会制造重复历史',async t=>{
 const f=setup(t);vm.runInContext(`addProfitHistory('legacy',{dedupeKey:'v3-1',strategyVersion:'trend_only_v3',exitTime:1000,netPnl:1});addProfitHistory('legacy',{dedupeKey:'v3-1',strategyVersion:'trend_only_v3',exitTime:1000,netPnl:1,PostExitMFE_8:2,postExitAnalyticsPostHocOnly:true})`,f.ctx);
 const r=await f.call('/api/profit-history?id=legacy');assert.equal(r.code,200);assert.equal(r.data.items.length,1);assert.equal(r.data.items[0].PostExitMFE_8,2);assert.equal(r.data.items[0].postExitAnalyticsPostHocOnly,true);
});

test('Forward Test API defaults exclude old revisions and preserve old history explicitly',async t=>{
 const f=setup(t);await migrate(f);
 vm.runInContext(`const forwardScope=v3Scope(TrendOnlyV3.normalizeConfig(config.accounts[0].trendOnlyConfig));stateMap.legacy.profitHistory=[{...forwardScope,entryMode:'pullback_entry',netPnl:2,netR:1},{...forwardScope,strategyRevision:'V3_20261009_STRUCTURE',netPnl:-5,netR:-2},{...forwardScope,strategyRevision:undefined,netPnl:-7,netR:-3}]`,f.ctx);
 const analysis=await f.call('/api/trend-only/analytics');assert.equal(analysis.code,200);assert.equal(analysis.data.summary.trades,1);assert.equal(analysis.data.strategyRevision,require('../strategy/trend_v3/scope').REVISION);assert.equal(analysis.data.experimentId,'V3_STD_20261015_C');assert.equal(analysis.data.forward.modeFunnel.breakout_entry.Filled,0);
 assert.equal(analysis.data.forward.independentShadows.V3_COST_TIGHT.initialized,false);assert.match(analysis.data.forward.independentShadows.V3_COST_TIGHT.message,/尚未形成有效样本/);
 const history=await f.call('/api/profit-history?id=legacy');assert.equal(history.data.items.length,1);
 const all=await f.call('/api/profit-history?id=legacy&strategyVersion=all&strategyRevision=all');assert.equal(all.data.items.length,3);
 assert.equal((await f.call('/api/trend-only/analytics',undefined,false)).code,401);
 const publicStatus=JSON.stringify((await f.call('/api/public/status',undefined,false)).data);for(const key of ['modeAudit','shadowBooks','portfolioRiskKey','PostStopMFE','signalJournal'])assert.equal(publicStatus.includes('"'+key+'"'),false);
});

test('停止后切换 V2 到 V3 会强制 Paper、发布真实引擎并清除瞬时状态',async t=>{
 const f=setup(t);seedLegacy(f,'v2');
 vm.runInContext('Object.assign(trendRuntime.get(config.accounts[0]),{signal:{directionRaw:"short"},preview:{qty:1},executionState:"READY_TO_OPEN",executionReason:"old",strategyState:"READY",candidateSetup:{grade:"A"},trendContext:{trendId:"old"},signalJournal:[{time:1}],journal:[{id:"history-1"}],simBalance:9988})',f.ctx);
 const switched=await migrate(f);assert.equal(switched.code,200,JSON.stringify(switched.data));
 const status=await f.call('/api/status');
 assert.equal(status.data.config.strategyType,'trend_only_v3');assert.equal(status.data.config.strategyMode,'Trend Only V3');assert.equal(status.data.config.trendOnlyConfig.version,'v3');
 assert.equal(status.data.config.tradeMode,'simulation');assert.equal(status.data.config.simulationEnabled,true);
 assert.deepEqual(status.data.strategyRuntime,{configuredType:'trend_only_v3',configuredVersion:'v3',activeEngine:'TrendOnlyV3',engineVersion:'v3',running:false,versionMismatch:false});
 const runtime=vm.runInContext('trendRuntime.get(config.accounts[0])',f.ctx);assert.equal(runtime.signal,undefined);assert.equal(runtime.preview,undefined);assert.equal(runtime.candidateSetup,undefined);assert.equal(runtime.trendContext,null);assert.equal(runtime.strategyState,'SCANNING');assert.equal(runtime.signalJournal.length,1);assert.equal(runtime.journal.length,1);assert.equal(runtime.simBalance,9988);
});

test('趋势版本切换对持仓、pending 与 unknown order 全部 fail closed',async t=>{
 for(const setupState of ['position','pending','unknown']){
  const f=setup(t);seedLegacy(f,'v2');
  vm.runInContext(setupState==='position'?'trendRuntime.get(config.accounts[0]).position={positionSize:1}':setupState==='pending'?'trendRuntime.get(config.accounts[0]).pendingOrder={status:"submitted"}':'trendRuntime.get(config.accounts[0]).pendingOrder={status:"unknown_order_state"}',f.ctx);
  const r=await f.call('/api/v4/migrate',{id:'legacy',target:'trend_only_v3',confirm:true});assert.equal(r.code,400,setupState);assert.equal(vm.runInContext('config.accounts[0].strategyType',f.ctx),'trend_only_v2');
 }
});

test('配置与运行时引擎版本不一致时状态告警且禁止启动',async t=>{
 const f=setup(t);await migrate(f);
 vm.runInContext('trendRuntime.get(config.accounts[0]).engineVersion="v2"',f.ctx);
 const status=await f.call('/api/status');assert.equal(status.data.strategyRuntime.activeEngine,'TrendOnlyV2');assert.equal(status.data.strategyRuntime.versionMismatch,true);assert.equal(status.data.state.trendOnly.executionState,'STRATEGY_VERSION_MISMATCH');
 const start=await f.call('/api/start',{});assert.equal(start.code,409);assert.match(start.data.error,/禁止启动/);assert.equal(vm.runInContext('stateMap.legacy.running',f.ctx),false);
});

test('/api/start 返回实际 Trend Only 版本、模式与运行状态',async t=>{
 const f=setup(t);await migrate(f);
 const r=await f.call('/api/start',{});assert.equal(r.code,200);assert.equal(r.data.strategyType,'trend_only_v3');assert.equal(r.data.strategyMode,'Trend Only V3');assert.equal(r.data.strategyVersion,'v3');assert.equal(r.data.running,true);assert.match(r.data.message,/Paper/);
});

test('Classic/Smart不能经普通配置切换到任何趋势版本',async t=>{
 for(const source of ['classic','smart_regime_v1']) for(const version of ['v1','v2','v3']) {
  const f=setup(t);vm.runInContext(`config.accounts[0].strategyType=${JSON.stringify(source)};saveConfig(config);trendRuntime.busy(config.accounts[0])`,f.ctx);
  const symbol=version==='v3'?'ETH':'BTC';const saved=await f.call('/api/config',{strategyType:'trend_only_'+version,strategyMode:'Trend Only '+version.toUpperCase(),symbol,trendOnlyConfig:{version},privateKey:'',apiSecret:'',starkPrivateKey:''});
  assert.equal(saved.code,400,JSON.stringify(saved.data));assert.match(saved.data.error,/LEGACY_MIGRATION_REQUIRED/);
  const status=await f.call('/api/status');assert.equal(status.data.config.strategyType,source);
  assert.equal(status.data.config.symbol,'ETH');assert.equal(status.data.config.hasPrivateKey,true);
  assert.equal(vm.runInContext('config.accounts[0].apiSecret',f.ctx),'secret');
  assert.equal(status.data.state.running,false);
  const start=await f.call('/api/start',{});assert.equal(start.code,400,JSON.stringify(start.data));assert.match(start.data.error,/LEGACY_RESTRICTED/);
 }
});

test('创建账户默认 V3 后保存 BTC V3 不留下旧引擎',async t=>{
 const f=setup(t);const created=await f.call('/api/account/create',{name:'BTC-paper',platform:'extended'});assert.equal(created.code,200);
 await f.call('/api/status'); // Dashboard initialization before config save.
 const saved=await f.call('/api/config',{strategyType:'trend_only_v3',symbol:'BTC',quoteAsset:'USDC',trendOnlyConfig:{version:'v3'}});assert.equal(saved.code,200,JSON.stringify(saved.data));
 const status=await f.call('/api/status');assert.equal(status.data.strategyRuntime.engineVersion,'v3');assert.equal(status.data.strategyRuntime.versionMismatch,false);assert.equal(status.data.state.running,false);
});

test('停止后显式保存可修复旧 V3/V1 标记并保留余额、历史与风控锁',async t=>{
 for(const endpoint of ['/api/config','/api/trend-only/config']){
  const f=setup(t);await migrate(f);
  vm.runInContext('Object.assign(trendRuntime.get(config.accounts[0]),{engineVersion:"v1",journal:[{id:"keep-history"}],signalJournal:[{time:1}],simBalance:9988,riskLock:true,riskLockReason:"保留保护锁"})',f.ctx);
  const before=await f.call('/api/start',{});assert.equal(before.code,409);
  const body=endpoint==='/api/config'?{strategyType:'trend_only_v3',trendOnlyConfig:{version:'v3'}}:{accountId:'legacy',strategyType:'trend_only_v3',config:{version:'v3'}};
  const saved=await f.call(endpoint,body);assert.equal(saved.code,200,JSON.stringify(saved.data));
  const status=await f.call('/api/status');assert.equal(status.data.strategyRuntime.engineVersion,'v3');assert.equal(status.data.strategyRuntime.versionMismatch,false);assert.equal(status.data.state.running,false);
  const s=vm.runInContext('trendRuntime.get(config.accounts[0])',f.ctx);assert.equal(s.simBalance,9988);assert.equal(s.journal[0].id,'keep-history');assert.equal(s.signalJournal[0].time,1);assert.equal(s.riskLock,true);assert.equal(s.riskLockReason,'保留保护锁');
 }
});

test('普通配置保存不能利用引擎修复绕过运行、持仓或待确认订单',async t=>{
 for(const kind of ['running','position','pending','unknown']){
  const f=setup(t);await migrate(f);
  vm.runInContext('trendRuntime.get(config.accounts[0]).engineVersion="v1"',f.ctx);
  vm.runInContext(kind==='running'?'config.accounts[0].running=true;stateMap.legacy.running=true;saveConfig(config)':kind==='position'?'trendRuntime.get(config.accounts[0]).position={positionSize:1}':`trendRuntime.get(config.accounts[0]).pendingOrder={status:${JSON.stringify(kind==='unknown'?'unknown_order_state':'submitted')}}`,f.ctx);
  const saved=await f.call('/api/config',{strategyType:'trend_only_v3',trendOnlyConfig:{version:'v3'}});assert.equal(saved.code,400,kind);
  assert.equal(vm.runInContext('trendRuntime.get(config.accounts[0]).engineVersion',f.ctx),'v1');
 }
});
