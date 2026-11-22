"use strict";
function observe(previous,analysis,time) {
 const a=structuredClone(previous||{since:time,bars:0,signals:0,reasons:{},recent:[]});
 if(!(analysis?.closedAt>0)||analysis.closedAt<=(a.lastBarAt||0)||a.recent.some(e=>e.closedAt===analysis.closedAt))return a;
 const row={closedAt:analysis.closedAt,checkedAt:time,code:analysis.code,side:analysis.side||null};
 a.lastBarAt=analysis.closedAt;a.bars++;if(row.side)a.signals++;
 a.reasons[row.code]=(a.reasons[row.code]||0)+1;
 a.recent=[...a.recent,row].slice(-128);
 return a;
}
function overview({accounts,classicPaper,classicLive,independentEngine,state,scheduler,now=Date.now()}) {
 return accounts.filter(a=>!a.archivedAt).map(a=>{
  try{
   const live=classicLive?.get(a.id),classic=classicPaper.get(a.id),engine=independentEngine(a);
   const book=live||classic||engine?.get(a),view=live?classicLive.view(a):classic?classicPaper.view(a):engine?.view(a,state(a.id));
   const orders=book?.orders,runtime=scheduler.status(a.id),st=state(a.id)||{};
   return {id:a.id,name:a.name,strategy:view?.strategyLabel||(classic?"classic":a.strategyType),mode:a.tradeMode==="simulation"?"Paper":"Live",
    running:!!book?.running,position:!!(book?.position||view?.position),side:view?.position?.side||book?.position?.side||(book?.position?book.settings?.side:null),
    positionKnown:view?.native?!!view.updatedAt:!!book,unmanagedPosition:!!view?.unmanagedPosition,
    pending:!!book?.pending,tradeCount:book?.trades?.length??0,
    activeOrders:orders?orders.filter(o=>o.status==="SUBMITTED").length:book?.pending?1:0,
    submitted24h:orders?orders.filter(o=>o.submittedAt>=now-86400000).length:null,
    realized:book?.realized??(book?.trades?.every(t=>t.netPnl!==null)?book.trades.reduce((n,t)=>n+t.netPnl,0):null),
    quoteAt:view?.market?.quoteTime||view?.updatedAt||null,lastCheckAt:runtime.finishedAt||book?.updatedAt||null,
    reason:st.activeError||view?.decision?.reason||view?.notice||"尚未配置或启动",
    code:view?.decision?.code||null,marketState:view?.market?.state||(!view?.mark?"unavailable":"fresh"),
    audit:book?.audit?{since:book.audit.since,bars:book.audit.bars,signals:book.audit.signals}:null,runtime};
  }catch(e){return {id:a.id,name:a.name,strategy:a.strategyType,reason:e.message,marketState:"unavailable"};}
 });
}
module.exports={observe,overview};
