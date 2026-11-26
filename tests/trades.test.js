const fs=require('fs'),vm=require('vm');
const ctx={window:{},console,localStorage:{s:{},getItem(k){return this.s[k]??null},setItem(k,v){this.s[k]=v}},document:{addEventListener(){}},Intl,Date,Math,Number,String,Array,Set,JSON};
vm.createContext(ctx);
// Pages load common.js before their own script, so mirror that order here.
// Running them as separate scripts in one context also catches any top-level
// name declared twice (V8 throws a SyntaxError, just like the browser).
const path=require('path');
vm.runInContext(fs.readFileSync(path.join(path.dirname(process.argv[2]),'common.js'),'utf8'),ctx,{filename:'common.js'});
vm.runInContext(fs.readFileSync(process.argv[2],'utf8')+';this.api={validateTrade,calcPnl,calcR,calcStats,tradesToCsv,parseCsv,csvToTrades,loadTrades,saveTrades,isValidDate,tradeMetrics,statsFromMetrics,readCsvFile,csvToRawRecords,recordsToCsv,MAX_IMPORT_ROWS};',ctx);
const a=ctx.api;let pass=0,fail=0;const ok=(c,m)=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+m);};
const L=a.validateTrade({date:'2026-11-25',ticker:'aapl',side:'long',entry:'10',exit:'11',shares:'100',risk:'50',setup:'ORB',notes:''}).trade;
const S=a.validateTrade({date:'2026-11-24',ticker:'TSLA',side:'short',entry:'200',exit:'210',shares:'10',risk:'',setup:'=HYPERLINK("x")',notes:'hi, "there"\nline2'}).trade;
ok(L.ticker==='AAPL','uppercase');ok(a.calcPnl(L)===100,'long pnl');ok(a.calcPnl(S)===-100,'short pnl');
ok(a.calcR(L)===2&&a.calcR(S)===null,'R');
const st=a.calcStats([L,S]);ok(st.winRate===0.5&&st.profitFactor===1&&st.expectancy===0&&st.avgR===2,'stats '+JSON.stringify(st));
ok(!a.isValidDate('2026-02-31')&&a.isValidDate('2026-02-28'),'date check');
ok(!a.validateTrade({...L,entry:'abc'}).ok&&!a.validateTrade({...L,shares:'Infinity'}).ok,'reject bad numbers');
const csv=a.tradesToCsv([L,S]);
ok(csv.includes(`"'=HYPERLINK(""x"")"`),'formula guarded');
const back=a.csvToTrades(csv+'\r\n2026-13-01,X,long,1,1,1,,,\r\n');
ok(back.trades.length===2&&back.errors.length===1,'roundtrip + reject row');
ok(back.trades[1].setup==='=HYPERLINK("x")'&&back.trades[1].notes==='hi, "there"\nline2','unguard + quotes/newlines');
ok(a.validateTrade({...L,notes:"'quoted"}).trade.notes==="'quoted"&&a.csvToTrades(a.tradesToCsv([{...L,notes:"'quoted"}])).trades[0].notes==="'quoted",'normal apostrophe kept');
// Part A refactor: metrics computed once, shared CSV helpers in common.js
const m=a.tradeMetrics(L);ok(m.pnl===100&&m.r===2&&m.trade===L,'tradeMetrics');
ok(a.calcR(L,40)===0.8,'calcR reuses passed pnl');
ok(JSON.stringify(a.statsFromMetrics([L,S].map(a.tradeMetrics)))===JSON.stringify(st),'statsFromMetrics matches calcStats');
ok(a.calcStats([]).totalPnl===null&&a.calcStats([]).profitFactor===null,'empty stats');
ok(a.csvToTrades('date,ticker\r\n2026-01-01,A').errors[0]==='Missing columns: side, entry, exit, shares','missing columns message');
ok(a.csvToTrades('date,ticker,side,entry,exit,shares').errors[0]==='File has no data rows.','no data rows message');
ok(/Too many rows/.test(a.csvToTrades('date,ticker,side,entry,exit,shares\n'+'x\n'.repeat(a.MAX_IMPORT_ROWS+1)).errors[0]),'row limit');
ok(a.csvToTrades('NOTES,Shares,exit,entry,side,ticker,date,junk\n"a,b",1,2,1,long,X,2026-01-02,zz').trades[0].notes==='a,b','header order/case free');
const raw=a.csvToRawRecords('h\n"=x"\n',[{header:'h',key:'k',text:false}],['h']);ok(raw.rows[0].raw.k==='=x'&&raw.rows[0].line===2,'csvToRawRecords: numeric cols not unguarded');
ok(a.recordsToCsv([{k:null,t:'@x'}],[{header:'k',key:'k'},{header:'t',key:'t',text:true}])==="k,t\r\n,'@x",'recordsToCsv null + guard');
(async()=>{
await a.saveTrades([L]);ctx.localStorage.s['tradeJournal.v1.trades']=JSON.stringify([L,{bad:1}]);const t=await a.loadTrades();ok(t.length===1,'storage revalidated');
let msg='';try{await a.readCsvFile({size:3*1024*1024,text:async()=>'x'});}catch(e){msg=e.message;}ok(msg==='File is too large (max 2 MB).','file size limit');
ok(await a.readCsvFile({size:3,text:async()=>'abc'})==='abc','file read ok');
console.log(`\ntrade journal tests: ${pass} passed, ${fail} failed`);process.exitCode=fail?1:0;
})();
