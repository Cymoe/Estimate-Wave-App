const {spawnSync} = require("node:child_process");
const {readFileSync} = require("node:fs");
const {createHash,createPublicKey,publicEncrypt} = require("node:crypto");
const recipient=createPublicKey({key:Buffer.from("MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA2UbZGGVCUduxuBJ/QYXAvd3AK+rMHzdBBhnDBtDElPYkeQuFB7r8VTudq46HUE7Nx8nQh7K9v4/q7p9JXiqazEmJjPSoJQccj2wCPBsHlfkPi+wn/ALK/VQVPzeYGhCFWIHomwtfjJS3f3laHVgGEmqW90NwXjSKBLM2iUhISNWERaIQndhy8wfwJhlnDEeqNWWr0JFapbv2Gm8mUgoDNAk02vOYXkYVUe6Df19iBV2sFqWmvVwt6v3OYBKqRhi5XjILJujCclq5veJBKkIIftyLp3ar5Unb5FzJaKt/UKe6RNGEO1wgxgvAyY0FhdY2I03/hXX5nVtUFhnqViKsq3wlqG1zfghwfz/Rq9x+Hc+bRLludwRclWxafDizZ+A24HVN08GvxPfDfbb82JutWc3QgRkwhVgtoZLpsooTGQ9rEpcY/dIXaTkV8h3lGUO5jvjImxSWx32RkG0qABSS2whPnYAcmDDd2zeYqFqLvaI6cDdqDVU3Z+O/25XXATprAgMBAAE=","base64"),type:"spki",format:"der"});
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,"|");
if (!/^(?:dev|prod):basic-owl-573\|.+$/.test(key)) throw Error('Deployment mismatch');
function cli(args) {
  const r=spawnSync("../../node_modules/.bin/convex",args,{encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0)throw Error((r.stderr??"").match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments/i)?.[0]||"CLI");
  return r.stdout.trim();
}
const setting=k=>cli(['env','get',k]);
const read=q=>JSON.parse(cli(['run','--inline-query',q]));
const sha=v=>createHash("sha256").update(v).digest("hex");
const actors=new Set(['cf4caaa22ba1306458be866f42c859b5d2ad3a378756a25401bb8be264478728', 'ed39a02de91306ee7db26113929bf631487fc0164d705281530eb9b6fbe1ab09']);
const json=JSON.stringify;
const report={};
let stage="init";
function ensure(test,reason){if(!test)throw Error(reason)}
const ready=()=>JSON.parse(cli(["run","outreach:readiness"]));
function seal(label,x){
  const data=Buffer.from(json(x));
  for(let i=0;i<data.length;i+=270)console.log(label+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
}

function precondition(){
  const env=process.env,ev=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  const age=Date.now()-Date.parse(ev.head_commit.timestamp);
  ensure(env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_ACTOR==='Cymoe'&&env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    env.GITHUB_REF==='refs/heads/ops/confirmed-lookup-5ea1'&&env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===env.GITHUB_SHA&&age>=-60000&&age<900000&&Date.now()<1797960637000,'dispatch');
}
function checkStatus(){
  const c=ready();
  report.stopped=['general','individual','company'].every(x=>c.passStatus.some(p=>p.mode===x&&p.state==='stopped'&&p.inQueue===0))&&c.passStatus.every(p=>p.state==='stopped'&&p.inQueue===0);
  report.queue=c.lookupQueue;
  report.dnc=c.bulkDnc;
  report.connected=!!(c.sources.enformion&&c.sources.tracerfy);
  ensure(report.stopped&&report.connected&&!c.simulatedLookups&&!c.lookupQueue.running&&!c.lookupQueue.waiting&&c.bulkDnc.connected&&c.bulkDnc.priced&&!c.bulkDnc.screening&&!c.bulkDnc.creditHold&&c.bulkDnc.perNumberMicros===20000,'notReady');
}
function getRates(){
 const raw=setting("OUTREACH_PROVIDER_MAX_MICROS");
 const r=JSON.parse(raw||"{}");
 ensure(r&&typeof r==='object'&&!Array.isArray(r)&&Object.entries(r).every(([k,v])=>/^[a-z0-9-]+$/.test(k)&&Number.isSafeInteger(v)&&v>=0),'rates');
 ensure((r['tracerfy-dnc']??20000)===20000&&(r.tracerfy??100000)===100000&&
   [0,250000].includes(r.enformion??0)&&Object.keys(r).every(k=>['enformion','tracerfy-dnc','tracerfy','opensosdata'].includes(k)||r[k]===0),'rates');
 return r;
}
function inventory(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  ensure(sha(id)==="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1","scope");
  const budgets=read(`
    const l=await ctx.db.get(${json(id)});
    if(!l||l.archivedAt||l.filling||l.removing||!l.definition.companyOwned||l.definition.who!=='investor')return [];
    const entries=await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq('organizationId',l.organizationId).eq('listId',l._id)).collect();
    return entries.map(e=>({id:e._id,ref:e.runKey}));
  `);
  const match=hash=>budgets.find(b=>sha(b.ref)===hash)?.id;
  const start=match("69a319c0cb0e5dde74d29730884aed3fbaca382dabc9dbaca5bc861683f6c372"),last=match("9fceff7bc66d07fb406b90c7d19100821620240c8c61f614c231a1a608218b4e");
  ensure(start&&last,'history');
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;

  const t=read(helpers+`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${json(id)},l=await ctx.db.get(listId),organizationId=l.organizationId;
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    const org=await ctx.db.get(organizationId);
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const orig=await ctx.db.get(${json(start)}),prior=await ctx.db.get(${json(last)});
    if(prior.requestedBy!==user._id||prior.listId!==l._id||orig.listId!==l._id||orig.organizationId!==organizationId||prior.organizationId!==organizationId)return {badOrg:true};
    const entries=await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',organizationId).eq('listId',l._id)).collect();
    const booked=entries.filter(b=>b._creationTime>=orig._creationTime).reduce((n,b)=>n+b.usedMicros,0);
    const members=await ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',listId)).collect();
    const known=await knownOf(ctx,organizationId),ids=[],all=[],stat={};
    if(members.length!==l.rowCount||new Set(members.map(m=>m.contactId)).size!==members.length)return {badList:true};
    if(await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId)).first())return {busy:true};
    const add=k=>stat[k]=(stat[k]??0)+1;
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {badMember:true};
      const e=cellsOf(c);
      if(isSampleRun(c)||c.afterLookup||Object.values(e).some(f=>f?.simulated||f?.status==="running"))return {busy:true};
      if(e.email.status==='failed'||e.phone.status==='failed')add('listFailed');
      if(c.person?.name&&!c.phones?.length&&!c.emails?.length)add('namedGap');
      if(e.email.budgetId!==prior._id&&e.phone.budgetId!==prior._id)continue;
      all.push(c._id);
      if(c.phones?.length||c.emails?.length){add('found');continue;}
      for(const k of ['phone','email']){
        const f=e[k];
        add(k+'-'+f.status);
        if(f.budgetId!==prior._id)add('wrongBudget');
        if(f.tries?.some(x=>x.source==='tracerfy'&&x.outcome==='miss'))add(k+'Miss');
        if(f.tries?.some(x=>x.source==='enformion'&&/confirmed maximum price/.test(x.note||'')))add(k+'Rate');
      }
      const h=await ctx.db.query('outreachFreeCandidates').withIndex('by_contact',q=>q.eq('contactId',c._id)).unique();
      if(h?.pending)add('pending');
      if(!c.person?.name||!c.company||h?.phone||c.leadId||c.clientId||knownFor(c,known)||c.email?.state==='opted_out'||c.kinds.includes('realtor')||
         ['lead','client','skip','not_interested','done'].includes(c.status)||
         await ctx.db.query('outreachQueue').withIndex('by_contact',q=>q.eq('contactId',c._id)).first()||
         await ctx.db.query('outreachDncRetries').withIndex('by_contact',q=>q.eq('contactId',c._id)).first()){add('exclude');continue;}
      ids.push(c._id);
    }
    return {organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),listId,ids,all,wallet:org.walletBalanceCents,
        totals:{stat,booked,prior:prior.usedMicros,total:members.length,cap:orig.capCents,count:ids.length}};
  `);
  ensure(t.totals&&actors.has(sha(t.operator))&&sha(t.all.sort().join('|'))==='7583502e58ecb7d21295de4a05530e33b89b0bf19411f64d0eeee57b73f7d70f','scope');
  report.inventory=t.totals;
  report.fingerprint=sha(t.ids.sort().join('|'));
  return t;
}
const n=value=>/^-?\d+(?:\.0+)?$/.test(String(value))&&Number.isSafeInteger(Number(value))?Number(value):null;
const bool=v=>typeof v==="boolean"?v:null;
async function analytics() {
  const token=(setting("Tracerfy")||setting("TRACERFY_API_KEY")).trim();
  if(!token)return {missing:true};
  const since=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const outcomes=[];
  for (const url of ["https://www.tracerfy.com/v2/api/analytics/usage/?start_date="+since,"https://tracerfy.com/v2/api/analytics/usage/?start_date="+since,"https://www.tracerfy.com/v2/api/analytics/usage/"]) {
    try {
      const r=await fetch(url,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(12000),headers:{Authorization:"Bearer "+token,Accept:"application/json"}});
      outcomes.push(r.status);
      if([401,403,429].includes(r.status))break;
      if(!r.ok)continue;
      const body=await r.json(), data=body.data??body, b=data.balance,auto=b?.auto_topup;
      if(n(b?.credits)===null)continue;
      const rates={};
      for (const k of ["dnc.batch","instant_trace"])rates[k]=n(data.usage?.find?.(s=>s.service_key===k)?.rate);
      const usage=Object.fromEntries(Object.keys(rates).map(k=>{const entry=data.usage.find(s=>s.service_key===k);return [k,[n(entry?.requests),n(entry?.hits),n(entry?.credits)]]}));
      return {outcomes,usage,credits:n(b.credits),negative:n(b.negative_credits),auto:bool(auto?.enabled),threshold:n(auto?.threshold),hasPayment:bool(auto?.has_payment_method),rates};
    } catch {outcomes.push(0)}
  }
  return {outcomes};
}
const runKey="outreach-6fdcbbcf-238d-4554-9dec-eb2c48e1745f";
function summary(t){
  const s=read(`
    const {organizationId,listId,ids,userId,runKey}=${json({organizationId:t.organizationId,listId:t.listId,ids:t.ids,userId:t.userId,runKey})};
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",runKey)).unique();
    if(!b||b.listId!==listId||b.requestedBy!==userId)return {pending:true};
    const rows=await ctx.db.query("outreachQueue").withIndex("by_budget",q=>q.eq("budgetId",b._id)).collect();
    const totals={phones:0,callable:0,blocked:0,phoneOwners:0,clearOwners:0,addresses:0,verified:0,emailOwners:0,verifiedOwners:0,both:0,reachable:0,withheld:0,charges:0};
    const fields={},traces={},failures={},reasons={},sourceOwners={},queueStates={};
    const unlocks=(await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",b._creationTime)).collect())
      .filter(tx=>tx.type==="unlock"&&ids.includes(tx.contactId)&&tx.createdBy===userId);
    const debits=unlocks.reduce((p,x)=>p-x.amountCents,0);
    let blockedDnc=0,litigators=0,blank=0,blockedOnly=0,anyContact=0,bothAny=0,blockedOwners=0;
    for(const r of rows)inc(queueStates,r.state);
    function inc(obj,key){obj[key]=(obj[key]||0)+1}
    let complete=!rows.length;
    for(const id of ids){
      const c=await ctx.db.get(id);
      if(!c||c.organizationId!==organizationId)return {changed:true};
      const seen=new Set();
      for(const field of ["phone","email"]){
        const e=c.enrichment?.[field];
        if(!e||e.budgetId!==b._id||!["found","none","failed"].includes(e.status))complete=false;
        if(e?.budgetId!==b._id)continue;
        inc(fields,field+"-"+e.status);
        totals.charges+=e.chargedCents??0;
        const ts=e.tries||[];
        for(const a of ts)if(["tracerfy","tracerfy-dnc","shared","leadocean","treg","exa","linked"].includes(a.source))inc(traces,a.source+"-"+a.outcome);
        for(const tr of ts)if(["tracerfy","tracerfy-dnc","shared","leadocean","treg","exa","linked","enformion","zerobounce"].includes(tr.source)&&["hit","miss","error"].includes(tr.outcome))seen.add(tr.source+"-"+tr.outcome);
        if(e.status==="failed"){
          const text=[e.error,...ts.map(t=>t.note)].join(" ");
          inc(reasons,/Sold/.test(text)?"sold":/unpriced|confirmed maximum|price/i.test(text)?"unpriced":/cap/i.test(text)?"cap":/busy|timeout|HTTP 429|no answer/i.test(text)?"busy":"other");
          inc(failures,ts.at(-1)?.source==="tracerfy-dnc"?"dnc":/out of credit|HTTP 402|insufficient credit/i.test(text)?"credit":/cap|maximum price|unpriced/i.test(text)?"pricing":/timeout|timed out/i.test(text)?"timeout":"other");
        }
      }
      const phones=c.phones??[],emails=c.emails??[];
      const clear=phones.filter(p=>p.dnc===false&&!p.litigator&&/^1?\\d{10}$/.test(p.number.replace(/\\D/g,""))).length;
      const verified=emails.filter(e=>e.verified===true&&e.email.trim()).length;
      for(const k of seen)inc(sourceOwners,k);
      blockedDnc+=phones.filter(x=>x.dnc).length;litigators+=phones.filter(x=>x.litigator).length;
      if(phones.some(p=>p.dnc||p.litigator))blockedOwners++;
      if(phones.length&&!clear)blockedOnly++;
      if(!phones.length&&!emails.length)blank++;else anyContact++;
      if(phones.length&&emails.length)bothAny++;
      totals.phones+=phones.length;totals.callable+=clear;totals.blocked+=phones.filter(p=>p.dnc||p.litigator).length;
      totals.addresses+=emails.length;totals.verified+=verified;
      if(phones.length)totals.phoneOwners++;if(clear)totals.clearOwners++;if(emails.length)totals.emailOwners++;if(verified)totals.verifiedOwners++;
      if(clear&&verified)totals.both++;if(clear||verified)totals.reachable++;
      const retry=await ctx.db.query("outreachDncRetries").withIndex("by_contact",q=>q.eq("contactId",id)).first();
      if(retry&&retry._creationTime>=b._creationTime)totals.withheld+=retry.screen.phones.length;
    }

    const {capCents,usedMicros,walletCents,verifiedEmails,callablePhones,blocked,providers}=b;
    const receipts=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',b._id)).collect();
    const receiptCounts={};
    for(const r of receipts){
      if(!ids.includes(r.contactId)||r.organizationId!==organizationId||r.listId!==listId)return {changed:true};
      const ret=receiptCounts[r.source]??={responses:0,review:0,saved:0,archive:0,credits:0,anyCandidates:0};
      ret.responses++;
      inc(ret,r.billed);
      inc(ret,'http'+r.status);
      if(r.review)ret.review++;
      if(r.saved)ret.saved++;
      if(r.file)ret.archive++;
      if(r.credits)ret.credits+=r.credits;
      if(r.candidatePhones||r.candidateEmails)ret.anyCandidates++;
    }
    const other=(await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq("organizationId",organizationId).eq("listId",listId)).collect()).filter(x=>x._creationTime>b._creationTime).reduce((n,e)=>n+e.usedMicros,0);

    const org=await ctx.db.get(organizationId);
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    const list={owners:members.length,phone:0,clear:0,verified:0,email:0,named:0,blank:0};
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||c.organizationId!==organizationId||m.organizationId!==organizationId)return {changed:true};
      if(c.person?.name)list.named++;
      if(c.phones?.length)list.phone++;
      if(c.phones?.some(p=>p.dnc===false&&!p.litigator))list.clear++;
      if(c.emails?.length)list.email++;
      if(c.emails?.some(e=>e.verified===true&&e.email.trim()))list.verified++;
      if(c.person?.name&&!c.phones?.length&&!c.emails?.length)list.blank++;
    }
    return {complete,other,receiptCounts,blockedDnc,litigators,blank,blockedOnly,blockedOwners,anyContact,bothAny,sourceOwners,queueStates,reasons,list,debits,transactions:unlocks.length,rows:rows.length,screening:rows.filter(r=>r.state==="screening").length,
     scopeOK:rows.every(r=>ids.includes(r.contactId)&&r.organizationId===organizationId),
     fields,traces,failures,totals,capCents,usedMicros,walletCents,verifiedEmails,callablePhones,blocked,providers,
     walletDelta:${json(t.wallet)}-org.walletBalanceCents};
  `);

  return s;
}

function checked(){
  checkStatus();
  ensure(getRates().enformion===250000,'price');
  const t=inventory();
  const v=t.totals, a=v.stat, count=v.count;
  ensure(report.fingerprint==='686ba9cf5c5921673d870daec12ef6271d386bcccb53764d844e74caacf7f303'&&sha([v.cap,v.booked,v.total,count].join('/'))==='53a384c6eaa0a16e4d2f6513691928a67eba0c61176f17530b78869a0a134dc8'&&
    !a.exclude&&!a.wrongBudget&&count===a.namedGap&&a.found===1&&count===a['phone-failed']&&count===a['email-failed']&&
    a.phoneRate===count&&a.emailRate===count&&a.phoneMiss===count&&a.emailMiss===count,'target');
  const already=read(`
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",${json(t.organizationId)}).eq("runKey",${json(runKey)})).first();
    return !!b;
  `);
  ensure(!already,'prior');
  return t;
}
async function main(){
 stage='dispatch';precondition();
 stage='source';
 const lib=readFileSync('convex/lib/outreach.ts','utf8');
 ensure(lib.includes('export const COMPANY_UNLOCK_CENTS = 200;'),'wallet');
 for(const [name,allowed] of [
   ['TRACERFY_API_BASE',/^https:\/\/(www\.)?tracerfy\.com\/v1\/api\/?$/],
   ['TRACERFY_DNC_API_BASE',/^https:\/\/(www\.)?tracerfy\.com\/v2\/api\/?$/],
   ['ENFORMION_API_BASE',/^https:\/\/(?:devapi|api)\.enformion\.com\/?$/]]){
   const base=setting(name);ensure(!base||allowed.test(base),'host');
 }
 stage='scope';
 const initial=checked();
 const {cap,booked,count}=initial.totals;
 const capCents=cap-booked/10000,walletLimit=count*200;
 ensure(Number.isInteger(capCents)&&capCents>=count*(25+10+3*2)&&initial.wallet>=walletLimit,'limits');
 stage='balance';
 const a=report.before=await analytics();
 ensure(a.auto===false&&a.negative===0&&a.credits*2>=capCents&&a.rates["dnc.batch"]===1&&a.rates.instant_trace===5,'balance');
 stage='confirm';
 const t=checked();ensure(json(t)===json(initial),'changed');
 precondition();
 seal('BEFORE',report);
 const request={organizationId:t.organizationId,listId:t.listId,contactIds:t.ids,bulk:true,fields:['phone','email'],providerBudget:{runKey,capCents}};
 // Single submission. The rest is read only, including on an ambiguous reply.
 stage='submit';
 try{
   const sub=JSON.parse(cli(['run','--identity',json({subject:t.userId}),'outreach:enrich',json(request)]));
   report.request={queued:n(sub.queued),maxWallet:n(sub.costCents)};
 }catch{report.request={ambiguous:true}}
 seal('ACK',report.request);
 stage='observe';
 for(let i=0;i<125;i++){
    if(i)await new Promise(resolve=>setTimeout(resolve,i<10?8500:i<30?16000:25000));
    let x;
    try{x=summary(t)}catch{if(i<3)continue;throw Error('read')};
    report.snapshot=x;
    if([3,12,25,55].includes(i))seal('UPDATE'+i+'X',x);
    if(x.pending&&i>=2)break;
    if(!x.pending){
      ensure(x.scopeOK&&x.capCents===capCents&&x.usedMicros<=capCents*10000&&x.walletCents<=walletLimit&&
        x.providers.every(p=>p.units===0||p.usedMicros===p.units*({'tracerfy-dnc':20000,tracerfy:100000,enformion:250000})[p.source]),'limit');
      if(x.complete)break;
    }
 }
 stage='verify';
 report.after=await analytics();
 const final=ready();
 report.landAfter=final.passStatus.filter(p=>p.mode==='general'||p.mode==='individual').map(({mode,state,total,inQueue,screened,submitted})=>({mode,state,total,inQueue,screened,submitted}));
 report.queueAfter=final.lookupQueue;
 report.screeningAfter=final.bulkDnc.screening;
 const x=report.snapshot;
 report.actualTracerfy=a.credits-report.after.credits;
 report.reserved=booked+x.usedMicros+x.other;
 ensure(report.landAfter.length>=2&&report.landAfter.every(p=>p.state==='stopped'&&p.inQueue===0)&&!final.lookupQueue.waiting&&!final.lookupQueue.running&&!final.bulkDnc.screening&&x.complete&&x.scopeOK&&x.walletDelta===x.walletCents&&x.walletCents===x.debits&&x.walletCents===x.totals.charges&&x.transactions<=count&&report.reserved<=cap*10000&&report.after.auto===false&&x.list.blank===x.blank,'settlement');
 stage='settled';
}
main().catch(e=>{
 report.failed=true;
 if(['dispatch','source','wallet','host','scope','price','target','prior','limits','balance','changed','read','limit','settlement','notReady','history','rates','CLI','SyntaxError','TypeError','ReferenceError'].includes(e.message))report.error=e.message;
 process.exitCode=1;
}).finally(()=>seal('END',{stage,...report}));
