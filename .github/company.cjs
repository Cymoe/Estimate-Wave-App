// Check unresolved company emails with a zero provider budget. No phone requests or messages.
const {readFileSync}=require("node:fs");
const {spawnSync} = require("node:child_process");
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
const actors=new Set(['cf4caaa22ba1306458be866f42c859b5d2ad3a378756a25401bb8be264478728', 'ed39a02de91306ee7db26113929bf631487fc0164d705281530eb9b6fbe1ab09']);
const runKey="outreach-d39693f3-0fa8-4416-ad57-db1fcfec168c";
const sha=v=>createHash("sha256").update(v).digest("hex");
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
  return read(helpers+String.raw`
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
    const totals={eligible:0,probable:0,relatives:0,short:0,phoneHeld:0,stored:0,distinct:0,empty:0};
    const names=new Set();
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||c.organizationId!==organizationId||m.organizationId!==organizationId||!c.listIds.includes(listId))return {changed:true};
      if(!c.person?.name.trim()||c.phones?.length||c.emails?.length)continue;
      totals.empty++;
      const cells=cellsOf(c);
      if(c.leadId||c.clientId||c.afterLookup||isSampleRun(c)||!c.company||c.kinds.includes("realtor")||c.email?.state==="opted_out"||
         ["lead","client","skip","not_interested","done"].includes(c.status)||knownFor(c,known)||Object.values(cells).some(x=>x?.simulated||x?.status==="running"))continue;
      if(cells.phone.status!=="none"||cells.email.status!=="none")continue;
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
      if(!r||r.organizationId!==organizationId||r.at<=Date.parse(cells.email.at))continue;
      if(r.result!=="Company fallback pending" || cells.person?.status!=="found")continue;
      if(![cells.email,cells.phone].every(a=>a.tries?.some(t=>t.source==="tracerfy"&&t.outcome==="miss")))return {changed:true};
      if(await ctx.db.query("outreachQueue").withIndex("by_contact",q=>q.eq("contactId",c._id)).first())return {changed:true};
      const hold=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(hold?.pending)return {changed:true};
      if(hold?.phone)totals.phoneHeld++;
      if(r.stats?.oceanProbable)totals.probable++;
      if(c.person.via)totals.relatives++;
      if(c.person.name.trim().split(/\s+/).some((v,i,a)=>(i===0||i===a.length-1)&&v.replace(/\./g,"").length<2))totals.short++;
      names.add(c.person.name.toLowerCase().replace(/[^a-z0-9]+/g," ").trim());
      totals.eligible++;
      ids.push(c._id);
    }
    totals.distinct=names.size;
    const ocean=(await ctx.db.query("outreachOceanUsage").first())?.reserved??(await ctx.db.query("outreachFreePasses").withIndex("by_org",q=>q.eq("organizationId",organizationId)).collect()).find(p=>p.companyListId===listId)?.stats?.oceanReserved;
    return {listId,organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),ids,wallet:org.walletBalanceCents,totals,ocean};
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
    if(!b||b.listId!==listId||b.requestedBy!==userId)return {missing:true};
    const rows=await ctx.db.query("outreachQueue").withIndex("by_budget",q=>q.eq("budgetId",b._id)).collect();
    const counters={};
    const inc=k=>counters[k]=(counters[k]||0)+1;
    for(const id of ids){
      const c=await ctx.db.get(id),a=c?.enrichment?.email;
      if(!a||c.organizationId!==organizationId||a.budgetId!==b._id||c.enrichment?.phone?.budgetId===b._id)return {changed:true};
      inc(a.status);
      const e=await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",q=>q.eq("listId",listId).eq("contactId",id)).first();
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",id).eq("listId",listId)).first();
      if(e?.organizationId===organizationId&&e._creationTime>Date.now()-14*86400000){inc("evidence");if(r?.stats.oceanProbable)inc("oldProbableEvidence");}
      if(r?.stats.oceanProbable&&a.tries?.some(t=>t.source==="leadocean"))inc("priorRevisited");
      if(r?.stats.oceanProbable&&c.emails?.some(x=>x.verified))inc("priorVerified");
      if(a.tries?.some(t=>t.source==="leadocean"&&t.note==="Incomplete search. No contact used."))inc("incomplete");
      if(a.tries?.some(t=>t.source==="leadocean"&&t.note==="No confirmed contact."))inc("noMatch");
      if(a.tries?.some(t=>t.source==="leadocean"&&t.note?.startsWith("Saved possible")))inc("possible");
      if(a.tries?.some(t=>t.source==="linked"))inc("companyChecked");
      if(c.emails?.some(e=>e.verified))inc("verified");
      const h=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",id)).first();
      if(h?.pending)inc("pending");
      if(h?.phone)inc("savedPhone");
      if(a.error)inc(/cap|price/i.test(a.error)?"limit":/sold/i.test(a.error)?"sold":"otherError");
      for(const f of a.tries||[]){
        if(["treg-verify","zerobounce-free","emailvalidation","bouncelayer","reoon"].includes(f.source))inc(f.source+"-"+(["valid","invalid","pause","unsure"].includes(f.note)?f.note:f.outcome));
        if(["linked","leadocean","treg","exa"].includes(f.source))inc(f.source+"-"+f.outcome);
      }
    }
    const org=await ctx.db.get(organizationId);
    const ocean=(await ctx.db.query("outreachOceanUsage").first())?.reserved;
    return {counters,queue:rows.length,cap:b.capCents,used:b.usedMicros,wallet:b.walletCents,delta:${json(t.wallet)}-org.walletBalanceCents,oceanReserved:ocean??null};
  `);
}
async function main(){
  stage="authorization";
  const env=process.env;
  const ev=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,"utf8"));
  ensure(env.GITHUB_ACTOR==="Cymoe"&&env.GITHUB_REPOSITORY==="Cymoe/Estimate-Wave-App"&&env.GITHUB_RUN_ATTEMPT==="1"&&
    env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF==="refs/heads/ops/company-emails-da14"&&ev.created===true&&ev.after===env.GITHUB_SHA,"dispatch");
  const age=Date.now()-Date.parse(ev.head_commit.timestamp);
  ensure(age>=-60000&&age<=900000&&Date.now()<Date.parse("2026-12-22T08:15:00Z"),"expired");
  stage="safety";
  const config=ready();
  report.land=landStopped(config);
  ensure(report.land&&config.passStatus.every(p=>p.state==="stopped"&&p.inQueue===0)&&
    !config.lookupQueue.running&&!config.lookupQueue.waiting&&!config.simulatedLookups&&
    config.bulkDnc.connected&&config.bulkDnc.priced&&config.bulkDnc.perNumberMicros===20000&&
    !config.bulkDnc.screening&&config.freeDiscovery.exa&&config.sources.tracerfy,"notReady");

  stage="check";
  const t=target();ensure(t?.totals&&actors.has(sha(t.operator)),"scope");
  report.before=t.totals; report.ocean=t.ocean;
  ensure(t.totals.empty===42&&t.totals.eligible===41&&t.ids.length===41&&new Set(t.ids).size===41&&t.ocean===439,"selection");
  stage="submit";
  const args={organizationId:t.organizationId,listId:t.listId,contactIds:t.ids,bulk:true,fields:["email"],providerBudget:{runKey,capCents:0}};
  try{
    const r=JSON.parse(cli(["run","--identity",json({subject:t.userId}),"outreach:enrich",json(args)]));
    report.accepted=r.queued;report.maxWallet=r.costCents;seal("ACK",{before:report.before,accepted:r.queued,cost:r.costCents});
  }catch{report.replyMissing=true}
  stage="verify";
  for(let i=0;i<67;i++){
    await new Promise(r=>setTimeout(r,9500));
    const a=report.after=summary(t);
    ensure(a.used===0&&a.wallet===0&&a.cap===0,"cost");
    if(!a.queue&&!a.counters.running)break;
    if(i%6===0)seal("STEP"+i+"R",a);
  }
  const after=ready();report.landAfter=landStopped(after);report.idle=!after.lookupQueue.running&&!after.lookupQueue.waiting;
  ensure(report.landAfter,"land");
  stage="checked";
}
main().catch(e=>{report.failed=true;process.exitCode=1}).finally(()=>seal("SEALED",{...report,stage}));
