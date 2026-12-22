// Read-only diagnostic. Counts and batch fingerprint only. No provider calls or mutations.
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
    const orig=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",${JSON.stringify(oldKey)})).unique();
    if(!orig||orig.listId!==listId||orig.capCents!==1980||orig.usedMicros!==240000)return {priorChanged:true,original:orig&&[orig.capCents,orig.usedMicros]};
    const booked=(await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq("organizationId",organizationId).eq("listId",listId)).collect())
      .filter(b=>b._creationTime>=orig._creationTime).reduce((n,b)=>n+b.usedMicros,0);
    const screened=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",${JSON.stringify(screenKey)})).unique();
    if(!screened||screened.listId!==listId||screened.usedMicros!==100000||screened.walletCents!==1000||booked!==340000)return {priorChanged:true,booked};
    const allowed=${JSON.stringify(freeKeys)};
    if(await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId)).first())return {busy:true};
    const known=await knownOf(ctx,organizationId),ids=[],distinct=new Set();
    const flags={},inc=k=>flags[k]=(flags[k]||0)+1;let group=0,priorFive=0,namedEmpty=0,otherList=0;
    let hasName=0,hasEmail=0,hasPhone=0,hasVerified=0;
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {badMember:true};
      const e=cellsOf(c);
      if(isSampleRun(c)||c.afterLookup||Object.values(e).some(f=>f?.simulated||f?.status==="running"))return {busy:true};
      if(c.phones?.length)hasPhone++;
      if(c.emails?.length)hasEmail++;
      if(c.emails?.some(x=>x.verified===true&&x.email.trim()))hasVerified++;
      if(c.person?.name)hasName++;
      if(e.phone.budgetId===screened._id&&c.phones?.length)priorFive++;
      if(c.person?.name&&!c.phones?.length&&!c.emails?.length)namedEmpty++;else continue;
      if(!c.person?.name||c.phones?.length||e.phone.status!=="none"||!e.phone.at?.startsWith("2026-12-03")||
        !e.phone.tries?.some(x=>x.source==="tracerfy"&&x.outcome==="miss"))continue;
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
      if(!r||r.organizationId!==organizationId||!["Company fallback pending","Awaiting free email verification"].includes(r.result))continue;
      const emailBudget=e.email?.budgetId&&await ctx.db.get(e.email.budgetId);
      if(emailBudget?.organizationId!==organizationId||emailBudget.listId!==listId||emailBudget.capCents!==0||!e.email.at?.startsWith("2026-12-22"))continue;
      if(!allowed.includes(emailBudget.runKey))inc("wrongPrior");
      if(e.email.status!=="failed")inc("notFailed");
      if(!/cap|pric/i.test(e.email.error||""))inc("noMatch");
      if(emailBudget.runKey===allowed[0])inc("fromCompanies");
      if(emailBudget.runKey===allowed[1])inc("fromSaved");
      group++;
      const h=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).unique();
      if(c.leadId)inc("lead");if(c.clientId)inc("client");if(knownFor(c,known))inc("known");
      if(c.email?.state==="opted_out")inc("optout");if(!c.company)inc("noCompany");if(c.kinds.includes("realtor"))inc("realtor");
      if(["lead","client","skip","not_interested","done"].includes(c.status))inc("excluded");
      if(h?.phone)inc("held");if(h?.pending)inc("pendingEmail");
      if((await ctx.db.query("outreachQueue").withIndex("by_contact",q=>q.eq("contactId",c._id)).first()))inc("queued");
      const retry=await ctx.db.query("outreachDncRetries").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(retry){inc("retry");if(retry._creationTime>Date.now()-86400000)inc("recent");}
      if(c.person?.via)inc("linked");
      if(!c.property?.address)inc("noProperty");
      if(c.listIds.length>1)otherList++;
      ids.push(c._id);distinct.add(c.person.name.toUpperCase().replace(/[^A-Z0-9]+/g," ").trim());
    }
    return {listId,organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),ids,wallet:org.walletBalanceCents,
      totals:{flags,count:members.length,group,hasName,hasEmail,hasPhone,hasVerified,namedEmpty,priorFive,uniqueNames:distinct.size,booked,otherList}};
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

try{
const t=target();
if(t.totals&&actors.has(sha(t.operator))){
 report.counts=t.totals;report.batch=sha(t.ids.sort().join("|"));report.affordable=t.wallet>=7600;
}else report.flags=Object.keys(t);
const r=ready();report.land=landStopped(r);report.queue=r.lookupQueue;
}catch{report.failed=true;process.exitCode=1}
seal("SEALED",report);
