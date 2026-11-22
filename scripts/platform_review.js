"use strict";
// Offline ledger review and historical signal diagnostics. This file submits no orders.
const fs=require('node:fs');
function statistics(trades,initial) {
 const sorted=[...trades].sort((a,b)=>a.time-b.time),wins=sorted.filter(t=>t.netPnl>0),losses=sorted.filter(t=>t.netPnl<0);
 const gain=wins.reduce((n,t)=>n+t.netPnl,0),loss=-losses.reduce((n,t)=>n+t.netPnl,0);
 const knownInitial=Number.isFinite(initial)&&initial>0;
 let balance=knownInitial?initial:0,peak=balance,maxDrawdown=0;
 for(const trade of sorted){balance+=trade.netPnl;peak=Math.max(peak,balance);if(knownInitial)maxDrawdown=Math.max(maxDrawdown,(peak-balance)/peak);}
 return {trades:sorted.length,wins:wins.length,losses:losses.length,net:gain-loss,
  profitFactor:loss?gain/loss:null,profitFactorNote:!loss?'没有已结算亏损样本，PF 无法有限估计':null,
  expectancy:sorted.length?(gain-loss)/sorted.length:null,maxDrawdownPct:knownInitial?maxDrawdown*100:null,
  drawdownBasis:'仅已结算交易权益；不包含持仓期间回撤',worstTrade:sorted.length?Math.min(...sorted.map(t=>t.netPnl)):null};
}
function review(input) {
 const time=Date.parse(input.at),since=Date.parse('2026-11-18T12:09:52Z');
 const profiles={turtle_4h_paper:{module:'turtle_4h',interval:'4h',key:'turtleConfig'},
  reversal_4h_paper:{module:'reversal_4h',interval:'4h',key:'reversalConfig'},
  pullback_15m_paper:{module:'pullback_15m',interval:'15m',key:'pullbackConfig'},
  chart_swing_1h_paper:{module:'chart_swing_1h',interval:'1h',key:'chartSwingConfig'}};
 const accounts=input.books.map(row=>{
  const a=input.accounts.find(a=>a.id===row.id),b=row.book,q=input.markets[a.symbol+'USDT']?.quote;
  const trades=(b.trades||[]).filter(t=>Number.isFinite(t.netPnl)),p=b.position;
  let valuation=null;
  if(row.file==='classic_paper_runtime.json'){
   const t=require('../terminal/classic-paper').targets(b,(+q.bidPrice+ +q.askPrice)/2);
   valuation={quoteTime:+q.time,netFloating:t.floating,equity:b.balance+t.floating,margin:t.margin,
    limitation:'经典 Paper 未模拟资金费和交易所强平，不能等同实盘收益'};
  }else if(p&&p.cost&&q){
   const exit=(p.side==='long'?+q.bidPrice:+q.askPrice)*(1+(p.side==='long'?-1:1)*p.cost.estimatedExitSlippage);
   const floating=require('../strategy/turtle_4h/book').net(p,exit);
   valuation={quoteTime:+q.time,netFloating:floating,equity:b.balance+floating,
    limitation:'资金费按持久化账本已计提值；停更期间新增资金费等待原生同步'};
  }
  const def=profiles[row.file.replace('.json','')];let signals=null;
  if(def){
   const C=require('../strategy/'+def.module+'/config'),analyze=require('../strategy/'+def.module+'/signal').analyze;
   const bars=input.markets[a.symbol+'USDT'][def.interval].map(r=>({time:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4]})).filter(b=>b.time+C.BAR<=time);
   const counts={},candidates=[],codes=[];
   for(let i=0;i<bars.length;i++){
    const at=bars[i].time+C.BAR;if(at<since)continue;
    const result=analyze(bars.slice(0,i+1),a[def.key],at+1);
    counts[result.code]=(counts[result.code]||0)+1;
    codes.push(result);
    if(result.side)candidates.push({at,side:result.side,code:result.code});
   }
   signals={type:'已使用历史数据的信号研究；非独立样本外，非前向收益',since,until:time,
    bars:codes.length,candidateSignals:candidates.length,reasons:counts,latest:codes.at(-1),lastCandidates:candidates.slice(-5)};
  }
  const initial=a.tradeMode==='simulation'?(b.initialEquity??a.simulationBalance):null;
  const startEquity=initial===null?null:initial+trades.filter(t=>t.time<since).reduce((n,t)=>n+t.netPnl,0);
  return {name:row.name,file:row.file,running:b.running,position:p?{side:p.side||b.settings?.side,entry:p.entry,qty:p.qty,adds:p.adds,openedAt:p.openedAt}:null,
   lastRecordedAt:b.updatedAt||b.lastActionAt||null,actual:statistics(trades,initial),
   sinceDeployment:statistics(trades.filter(t=>t.time>=since),startEquity),valuation,
   storedDecision:b.decision||null,signals};
 });
 return {at:input.at,source:input.source,sha:input.sha,accounts,
  limitations:['历史收盘信号数不是实际成交数，未伪造错过的订单和成交。','不同策略运行时间不同，不能按当前样本直接评定盈利能力。',
   '前向运行在 2026-11-22 凌晨约 04:43 北京时间后中断，恢复后另计观察窗口。','本报告未调整任何正式策略参数。']};
}
if(require.main===module){const [file,out]=process.argv.slice(2);if(!file)throw Error('Provide sanitized research input');const result=JSON.stringify(review(JSON.parse(fs.readFileSync(file,'utf8'))),null,2);if(out)fs.writeFileSync(out,result);else console.log(result);}
module.exports={review,statistics};
