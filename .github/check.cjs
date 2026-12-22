// One read-only snapshot. No provider requests or mutations.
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
const oldKey="outreach-d35c145e-725a-434c-9397-8f366472ffa0";
const freeKeys=['outreach-d39693f3-0fa8-4416-ad57-db1fcfec168c', 'outreach-a5688a08-d3ad-4dfb-bde0-a00098969d0a'];
const runKey="outreach-0329ef18-543d-41ea-8669-975e29b7e829";
const sha=v=>createHash("sha256").update(v).digest("hex");
const screenKey="outreach-83fc88c1-3147-43e6-850a-d41bcb24053a";
const actors=new Set(['cf4caaa22ba1306458be866f42c859b5d2ad3a378756a25401bb8be264478728', 'ed39a02de91306ee7db26113929bf631487fc0164d705281530eb9b6fbe1ab09']);
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  return read(`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),d=l?.definition;
    if(!l||l.removing||l.archivedAt||l.filling||d.who!=="investor"||d.minParcels!==5||!d.companyOwned||d.county!=="Midland"||l.rowCount!==180)return {badList:true};
    const organizationId=l.organizationId,org=await ctx.db.get(organizationId);
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    if(members.length!==180||new Set(members.map(m=>m.contactId)).size!==180)return {badCount:true};
    const previous=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",${JSON.stringify(runKey)})).first();
    if(!previous||previous.requestedBy!==user._id||previous.listId!==listId||previous.capCents!==1946)return {changed:true};
    const ids=[];
    for (const m of members) {
      const c=await ctx.db.get(m.contactId);
      if(c?.organizationId!==organizationId||m.organizationId!==organizationId)return {badOrg:true};
      if(c.enrichment?.phone?.budgetId===previous._id||c.enrichment?.email?.budgetId===previous._id)ids.push(c._id);
    }
    return {listId,organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),ids};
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
  const s=read(`
    const {organizationId,listId,ids,userId,runKey}=${json({organizationId:t.organizationId,listId:t.listId,ids:t.ids,userId:t.userId,runKey})};
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",runKey)).unique();
    if(!b||b.listId!==listId||b.requestedBy!==userId)return {pending:true};
    const rows=await ctx.db.query("outreachQueue").withIndex("by_budget",q=>q.eq("budgetId",b._id)).collect();
    const totals={phones:0,callable:0,blocked:0,phoneOwners:0,clearOwners:0,addresses:0,verified:0,emailOwners:0,verifiedOwners:0,both:0,reachable:0,withheld:0,charges:0};
    const extra={},fields={},traces={},failures={},reasons={},sourceOwners={},queueStates={};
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
      const mailTries=c.enrichment?.email?.tries||[];
      const validators=mailTries.filter(t=>["treg-verify","reoon","zerobounce-free","bouncelayer","emailvalidation","zerobounce"].includes(t.source)&&["miss","hit","error"].includes(t.outcome));
      const miss=seen.has("tracerfy-miss")&&!seen.has("tracerfy-hit");
      if(miss&&validators.length)inc(extra,"missWithVerification");
      if(miss&&validators.some(t=>t.note==="invalid"))inc(extra,"missWithInvalid");
      if(miss&&validators.some(t=>t.note==="unsure"))inc(extra,"missWithUnsure");
      if(miss&&mailTries.some(t=>t.source==="tracerfy"&&t.note==="No match"))inc(extra,"noMatch");
      if(miss&&mailTries.some(t=>t.source==="enformion"&&/confirmed maximum price/.test(t.note||"")))inc(extra,"enformionBlockedBeforeRequest");
      if(phones.length)for(const p of phones)if(p.source==="tracerfy")inc(extra,"tracerfyPhones");
      if(emails.length)for(const m of emails)if(m.source==="tracerfy"&&m.verified===true)inc(extra,"tracerfyAddresses");
      const held=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(held?.pending)inc(extra,"pending");
      if(held?.phone)inc(extra,"heldPhone");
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
    return {complete,extra,blockedDnc,litigators,blank,blockedOnly,blockedOwners,anyContact,bothAny,sourceOwners,queueStates,reasons,list,debits,transactions:unlocks.length,rows:rows.length,screening:rows.filter(r=>r.state==="screening").length,
     scopeOK:rows.every(r=>ids.includes(r.contactId)&&r.organizationId===organizationId),
     fields,traces,failures,totals,capCents,usedMicros,walletCents,verifiedEmails,callablePhones,blocked,providers,
     nextDelaySeconds:Math.max(0,...rows.map(r=>Math.ceil(((r.notBefore??0)-Date.now())/1000))),maxAttempt:Math.max(0,...rows.map(r=>r.attempt??0))};
  `);

  return s;
}

try{
 const t=target();
 if(t.ids&&actors.has(sha(t.operator))&&t.ids.length===38&&sha([...t.ids].sort().join("|"))==="7583502e58ecb7d21295de4a05530e33b89b0bf19411f64d0eeee57b73f7d70f")report.batch=summary(t);
 else report.mismatch=true;
 const r=ready(); report.land=landStopped(r);report.queue=r.lookupQueue;
}catch{report.failed=true;process.exitCode=1}
seal("SEALED",report);
