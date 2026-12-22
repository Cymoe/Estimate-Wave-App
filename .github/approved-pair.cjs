// One approved contact retry. No campaign, pass, configuration or billing operations.
const {spawnSync} = require("node:child_process");
const {readFileSync} = require("node:fs");
const {createHash,createPublicKey,publicEncrypt} = require("node:crypto");
const recipient=createPublicKey({key:Buffer.from("MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAnzPWHHG/ktH4rOIODnpJ9g50kiglgIvbxV+e3ZDsusxUE8M3XUvSEAsPWbCvTYRVjUBHBPQZTAjoIB6kqqcBi3HGs6o+d5mufcacSEhC7QxYowsTWSIgDu3mvYCj5TnzUwIvlkk27Vp7TstaIqNh2rsoK8L9rjc2S8E3JW5917hanIRWrTeOHdQVdQhZixjutEPnVrAdKDLSMy1tLpgzG6+TgfKnxrVSfJ19KuUggo1bh0+fluo2rgJU3uG/UhouWqJ9Lb6aUVBtoqRBA42KbY5nBYkYq4DntuX4zcj+CS/IFp1qNAqNPuj5Z6Q+Vv8nG470rWafXEVSgXSzNLlrDyjtr2rAOf7xoisAw1iSHWBQodT9p01L/DxVgBsPcScTikpevVYNWwggzYYefiw8nUi4+0488WapXHrQ5kr9zchnIQHCVFUPt6nX/JppFdWHrRuZD4bnhjV5QM18bdTOtG7wpnRUpBZEgBKy3EDjR+kklBV4x8/yJ0RKF7s38NdfAgMBAAE=","base64"),type:"spki",format:"der"});
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,"|");
if (!/^(?:dev|prod):basic-owl-573\|.+$/.test(key)) throw Error('Deployment mismatch');
function cli(args) {
  const r=spawnSync("../../node_modules/.bin/convex",args,{encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0)throw Error((r.stderr??"").match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments/i)?.[0]||"CLI");
  return r.stdout.trim();
}
const setting=k=>cli(['env','get',k]);
const read=q=>JSON.parse(cli(['run','--inline-query',q]));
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
const runKey="outreach-d35c145e-725a-434c-9397-8f366472ffa0";
const sha=v=>createHash("sha256").update(v).digest("hex");
const approvedLimits="70697d0f3b6e125cb5c1712c2b34327dc4b3ab09e4dbe095257ea5e2e3f71f3c";
const actors=new Set(['cf4caaa22ba1306458be866f42c859b5d2ad3a378756a25401bb8be264478728', 'ed39a02de91306ee7db26113929bf631487fc0164d705281530eb9b6fbe1ab09']);
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
  return read(helpers+`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),d=l?.definition;
    if(!l||l.removing||l.archivedAt||l.filling||d.who!=="investor"||d.minParcels!==5||!d.companyOwned||d.county!=="Midland"||l.rowCount!==180)return {badList:true};
    const organizationId=l.organizationId,org=await ctx.db.get(organizationId);
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    if(members.length!==180||new Set(members.map(m=>m.contactId)).size!==180)return {badCount:true};
    const previous=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",${JSON.stringify(runKey)})).first();
    if(previous)return {alreadyRequested:true};
    const known=await knownOf(ctx,organizationId),ids=[];
    let knownCount=0,hasName=0,hasEmail=0,hasPhone=0,hasVerified=0,withName=0;
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {badMember:true};
      const e=cellsOf(c);
      if(isSampleRun(c)||c.afterLookup||Object.values(e).some(f=>f?.simulated||f?.status==="running"))return {busy:true};
      if(c.phones?.length)hasPhone++;
      if(c.emails?.length)hasEmail++;
      if(c.emails?.some(x=>x.verified===true&&x.email.trim()))hasVerified++;
      if(c.person?.name)hasName++;
      if(c.leadId||knownFor(c,known)){knownCount++;continue}
      if(e.phone.status!=="failed"||e.email.status!=="failed"||c.phones?.length||c.emails?.length)continue;
      const trace=[...(e.phone.tries??[]),...(e.email.tries??[])].filter(t=>t.source==="tracerfy");
      if(!trace.length||!trace.every(t=>t.outcome==="skipped"&&/credit/i.test(t.note||"")))continue;
      if(!e.phone.bulkDnc||!c.company||c.kinds.includes("realtor")||!c.property?.address||
        ![e.phone,e.email].every(f=>Date.parse(f.at)<=Date.parse("2026-12-22T06:30:00Z"))||
        (await ctx.db.query("outreachQueue").withIndex("by_contact",q=>q.eq("contactId",c._id)).first()))return {changed:true};
      if(c.person?.name)withName++;
      ids.push(c._id);
    }
    return {listId,organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),ids,wallet:org.walletBalanceCents,
      totals:{count:members.length,knownCount,hasName,hasEmail,hasPhone,hasVerified,withName,held:ids.length}};
  `);
}
const json=JSON.stringify;
const report={};
let stage="init";
function ensure(test,reason){if(!test)throw Error(reason)}
const ready=()=>JSON.parse(cli(["run","outreach:readiness"]));
function landStopped(config){
  return [["general",1963],["individual",1352]].every(([mode,total])=>
    config.passStatus.find(p=>p.mode===mode&&p.total===total)?.state==="stopped");
}
function seal(label,x){
  const data=Buffer.from(json(x));
  for(let i=0;i<data.length;i+=270)console.log(label+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
}
function summary(t){
  return read(`
    const {organizationId,listId,ids,userId,runKey}=${json({organizationId:t.organizationId,listId:t.listId,ids:t.ids,userId:t.userId,runKey})};
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",runKey)).unique();
    if(!b||b.listId!==listId||b.requestedBy!==userId)return {pending:true};
    const rows=await ctx.db.query("outreachQueue").withIndex("by_budget",q=>q.eq("budgetId",b._id)).collect();
    const totals={phones:0,callable:0,blocked:0,phoneOwners:0,clearOwners:0,addresses:0,verified:0,emailOwners:0,verifiedOwners:0,both:0,reachable:0,withheld:0,charges:0};
    const fields={},traces={},failures={};
    function inc(obj,key){obj[key]=(obj[key]||0)+1}
    let complete=!rows.length;
    for(const id of ids){
      const c=await ctx.db.get(id);
      if(!c||c.organizationId!==organizationId)return {changed:true};
      for(const field of ["phone","email"]){
        const e=c.enrichment?.[field];
        if(!e||e.budgetId!==b._id||!["found","none","failed"].includes(e.status))complete=false;
        if(e?.budgetId!==b._id)continue;
        inc(fields,field+"-"+e.status);
        totals.charges+=e.chargedCents??0;
        const ts=e.tries||[];
        for(const a of ts)if(["tracerfy","tracerfy-dnc","shared","leadocean","treg","exa","linked"].includes(a.source))inc(traces,a.source+"-"+a.outcome);
        if(e.status==="failed"){
          const text=[e.error,...ts.map(t=>t.note)].join(" ");
          inc(failures,ts.at(-1)?.source==="tracerfy-dnc"?"dnc":/out of credit|HTTP 402|insufficient credit/i.test(text)?"credit":/cap|maximum price|unpriced/i.test(text)?"pricing":/timeout|timed out/i.test(text)?"timeout":"other");
        }
      }
      const phones=c.phones??[],emails=c.emails??[];
      const clear=phones.filter(p=>p.dnc===false&&!p.litigator&&/^1?\\d{10}$/.test(p.number.replace(/\\D/g,""))).length;
      const verified=emails.filter(e=>e.verified===true&&e.email.trim()).length;
      totals.phones+=phones.length;totals.callable+=clear;totals.blocked+=phones.filter(p=>p.dnc||p.litigator).length;
      totals.addresses+=emails.length;totals.verified+=verified;
      if(phones.length)totals.phoneOwners++;if(clear)totals.clearOwners++;if(emails.length)totals.emailOwners++;if(verified)totals.verifiedOwners++;
      if(clear&&verified)totals.both++;if(clear||verified)totals.reachable++;
      const retry=await ctx.db.query("outreachDncRetries").withIndex("by_contact",q=>q.eq("contactId",id)).first();
      if(retry&&retry._creationTime>=b._creationTime)totals.withheld+=retry.screen.phones.length;
    }
    const {capCents,usedMicros,walletCents,verifiedEmails,callablePhones,blocked,providers}=b;
    const org=await ctx.db.get(organizationId);
    return {complete,rows:rows.length,screening:rows.filter(r=>r.state==="screening").length,
     scopeOK:rows.every(r=>ids.includes(r.contactId)&&r.organizationId===organizationId),
     fields,traces,failures,totals,capCents,usedMicros,walletCents,verifiedEmails,callablePhones,blocked,providers,
     walletDelta:${json(t.wallet)}-org.walletBalanceCents};
  `);
}
async function main(){
  stage="authorization";
  const env=process.env;
  const ev=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,"utf8"));
  ensure(env.GITHUB_ACTOR==="Cymoe"&&env.GITHUB_REPOSITORY==="Cymoe/Estimate-Wave-App"&&env.GITHUB_RUN_ATTEMPT==="1"&&
    env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF==="refs/heads/ops/approved-contacts-5daa"&&ev.created===true&&ev.after===env.GITHUB_SHA,"dispatch");
  const age=Date.now()-Date.parse(ev.head_commit.timestamp);
  ensure(age>=-60000&&age<=900000&&Date.now()<Date.parse("2026-12-22T07:30:00Z"),"expired");
  stage="safety";
  const config=ready();
  report.land=landStopped(config);
  ensure(report.land&&config.passStatus.every(p=>p.state==="stopped"&&p.inQueue===0)&&
    !config.lookupQueue.running&&!config.lookupQueue.waiting&&!config.simulatedLookups&&
    config.bulkDnc.connected&&config.bulkDnc.priced&&config.bulkDnc.perNumberMicros===20000&&
    !config.bulkDnc.screening&&config.freeDiscovery.exa&&config.sources.tracerfy,"notReady");
  stage="rates";
  const rates=JSON.parse(setting("OUTREACH_PROVIDER_MAX_MICROS")||"{}");
  // Registry lookups require the person field, which is never requested here.
  ensure(rates&&typeof rates==="object"&&!Array.isArray(rates)&&
    (!Object.hasOwn(rates,"tracerfy")||rates.tracerfy===100000)&&
    (!Object.hasOwn(rates,"tracerfy-dnc")||rates["tracerfy-dnc"]===20000)&&
    Object.keys(rates).every(k=>["tracerfy","tracerfy-dnc","opensosdata"].includes(k)||rates[k]===0),"pricing");
  for(const [name,allowed] of [["TRACERFY_API_BASE",/^https:\/\/(www\.)?tracerfy\.com\/v1\/api\/?$/],["TRACERFY_DNC_API_BASE",/^https:\/\/(www\.)?tracerfy\.com\/v2\/api\/?$/]]){
    const value=setting(name);ensure(!value||allowed.test(value),"host");
  }
  stage="balance";
  const a=report.before=await analytics();
  ensure(a.auto===false&&a.negative===0&&a.credits>0&&a.rates["dnc.batch"]===1&&a.rates.instant_trace===5,"balance");
  stage="target";
  const t=target();
  if(!t?.totals){report.reason=Object.keys(t||{}).filter(k=>["badList","badMember","badOrg","badCount","mismatch","busy","alreadyRequested","changed"].includes(k));throw Error("list")}
  report.scope=t.totals;
  ensure(actors.has(sha(t.operator))&&t.ids.length===2&&new Set(t.ids).size===2&&t.totals.withName===1&&t.totals.knownCount===2&&
    t.totals.hasName===165&&t.totals.hasEmail===119&&t.totals.hasPhone===130&&t.totals.hasVerified===86,"selection");
  // Bind both ceilings to the approved snapshot. A different balance cannot
  // raise the cap, and any change to either amount cancels the request.
  const capCents=a.credits*config.bulkDnc.perNumberMicros/10000;
  const walletLimit=t.ids.length*200;
  ensure(sha(capCents+"/"+walletLimit)===approvedLimits&&t.wallet>=walletLimit,"limits");
  seal("CHECK",report);
  const request={organizationId:t.organizationId,listId:t.listId,contactIds:t.ids,bulk:true,
    fields:["phone","email"],providerBudget:{runKey,capCents}};
  // Only this one mutation. Never repeat a request, even on an ambiguous response.
  stage="submit";
  try{
    const submitted=JSON.parse(cli(["run","--identity",json({subject:t.userId}),"outreach:enrich",json(request)]));
    report.request={queued:n(submitted.queued),maxWallet:n(submitted.costCents)};
  }catch{report.replyMissing=true}
  seal("ACK",report.request??{replyMissing:true});
  stage="observe";
  for(let i=0;i<55;i++){
    if(i)await new Promise(resolve=>setTimeout(resolve,i<6?6500:13000));
    let s;
    try{s=summary(t)}catch{if(i<3)continue;throw Error("observation")}
    report.snapshot=s;
    if(s.pending&&i>=2)break;
    if(!s.pending){
      ensure(s.scopeOK&&s.capCents===capCents&&s.usedMicros<=capCents*10000&&s.walletCents<=walletLimit&&
        s.providers.every(p=>p.units===0||["tracerfy","tracerfy-dnc"].includes(p.source)),"ledger");
      if(s.complete)break;
    }
  }
  stage="final";
  report.after=await analytics();
  const final=ready();
  report.landAfter=landStopped(final);
  report.queueAfter=final.lookupQueue;
  report.holdAfter=final.bulkDnc.creditHold;
  ensure(report.landAfter&&report.snapshot?.complete&&report.snapshot.totals.charges===report.snapshot.walletCents,"settlement");
  stage="settled";
}
main().catch(e=>{
  report.failed=true;
  if(["dispatch","expired","notReady","pricing","host","balance","list","selection","limits","observation","ledger","settlement","CLI","SyntaxError","ReferenceError","TypeError"].includes(e.message)) report.error=e.message;
  process.exitCode=1;
}).finally(()=>seal("SEALED",{stage,...report}));
