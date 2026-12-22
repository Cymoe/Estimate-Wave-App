// Only read-only account analytics and queries. No lookup, billing or write calls.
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
const report={};
async function check(label,fn) {
  try {report[label]=await fn()} catch(e){report[label]={failed:true,type:e.name==="SyntaxError"?"parse":e.code==="MODULE_NOT_FOUND"?"module":/^[a-zA-Z ]{1,29}$/.test(e.message)?e.message:"check"}}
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
      return {outcomes,credits:n(b.credits),negative:n(b.negative_credits),auto:bool(auto?.enabled),threshold:n(auto?.threshold),hasPayment:bool(auto?.has_payment_method),rates};
    } catch {outcomes.push(0)}
  }
  return {outcomes};
}
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")+part("function passOwners(","const lookupScope =")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
  return read(helpers+`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),d=l?.definition;
    if(!l||l.removing||l.archivedAt||l.filling||d.who!=="investor"||d.minParcels!==5||!d.companyOwned||d.county!=="Midland"||l.rowCount!==180)return {badList:true};
    const organizationId=l.organizationId,org=await ctx.db.get(organizationId);
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    if(members.length!==180||new Set(members.map(m=>m.contactId)).size!==180)return {badCount:true};
    const known=await knownOf(ctx,organizationId),stats={},groups={},paused=await pausedOwners(ctx,organizationId), prior={};
    const inc=(k,v=1)=>stats[k]=(stats[k]||0)+v;
    const open=c=>c.status==="locked"||c.status==="failed"||c.status==="none"&&(!c.at||Date.now()>=Date.parse(c.at)+30*86400000);
    for(const m of members) {
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {badRow:true};
      const e=cellsOf(c),company=c.company!==undefined&&!c.kinds.includes("realtor");
      if(isSampleRun(c)||c.afterLookup||Object.values(e).some(f=>f?.simulated||f?.status==="running"))inc("unsafe");
      const phone=c.phones?.some(p=>p.dnc===false&&!p.litigator&&/^1?\\d{10}$/.test(p.number.replace(/\\D/g,""))),email=c.emails?.some(x=>x.verified===true&&x.email.trim());
      if(phone)inc("phone");if(email)inc("verified");if(phone&&email)inc("both");if(phone||email)inc("reachable");
      if(c.person?.name)inc("people");if(c.phones?.length)inc("anyPhone");if(c.emails?.length)inc("anyEmail");
      if(c.phones?.some(p=>!p.dnc&&!p.litigator))inc("uiCallable");
      if(c.phones?.some(p=>p.dnc===false))inc("explicitClear");
      if(c.phones?.some(p=>p.dnc===true))inc("anyDnc");
      if(paused.has(c._id))inc("staffProtected");
      if(!paused.has(c._id)&&[e.phone.status,e.email.status].includes("failed"))inc("staffFailed");
      if(c.leadId||knownFor(c,known)){inc("known");continue}
      const f=["person","phone","email"].filter(k=>(k!=="person"||company)&&open(e[k]));
      const group=f.join("+")||"unchanged";groups[group]=(groups[group]||0)+1;
      if(f.includes("phone"))inc(company?"companyPhones":"individualPhones");
      if(f.includes("email"))inc("emails");
      if(!c.person?.name&&f.length)inc("unnamedOpen");
      if(!c.person?.name&&!f.includes("person")&&f.length)inc("unnamedPhoneEmail");
      if(e.phone.status==="none"&&!open(e.phone))inc("freshMissPhone");
      if(e.email.status==="none"&&!open(e.email))inc("freshMissEmail");
      if(f.length)inc("open");
      if(!c.person?.name)inc("unnamed");
      if(f.length && paused.has(c._id))inc("staffProtectedOpen");
      if(!c.phones?.length||!c.emails?.length) {
        const fields=[...(!c.phones?.length?["phone"]:[]),...(!c.emails?.length?["email"]:[])];
        const attempts=fields.flatMap(k=>e[k].tries??[]);
        const trace=attempts.filter(t=>t.source==="tracerfy");
        if(trace.length&&trace.every(t=>t.outcome==="skipped")) {
          const reason=t=>t.note==="Missed before; not asked again"?"priorMiss":/credit/i.test(t.note||"")?"hold":/address/i.test(t.note||"")?"address":/connected/i.test(t.note||"")?"offline":/found/i.test(t.note||"")?"already":"other";
          for (const why of new Set(trace.map(reason)))inc((f.length?"due-":"other-")+why);
          if(!c.property?.address)inc("noProperty");
          if(!c.person?.name)inc("noOfficer");
          if(c.person?.address)inc("officerAddress");
          if(c.phones?.length&&c.phones.some(p=>!p.dnc&&!p.litigator))inc("canAlreadyCall");
        }
        if(trace.some(t=>t.outcome==="miss")&&c.person?.name&&e.person.at&&fields.every(k=>e[k].at<e.person.at))inc("personChangedSinceMiss");
        const k=(f.length?"open":"recent")+"-"+fields.join("+")+"-"+["hit","miss","error","skipped"].filter(v=>trace.some(t=>t.outcome===v)).join("+");
        prior[k]=(prior[k]||0)+1;
        if(!paused.has(c._id))inc("staffEligibleGap");
        if(!f.length&&c.phones?.length)inc("recentEmailOnly");
        if(!f.length&&!c.person?.name)inc("recentUnnamed");
        if(!f.length&&attempts.some(t=>["exa","treg","linked","leadocean"].includes(t.source)))inc("recentSawFree");
        if(!f.length&&attempts.some(t=>t.source==="tracerfy"&&t.outcome==="miss"))inc("recentTraceMiss");
        if(!f.length&&attempts.some(t=>t.source==="enformion"&&t.outcome==="miss"))inc("recentOtherMiss");
        if(!f.length&&!trace.length)inc("recentNoTrace");
        if(!f.length&&trace.some(t=>t.outcome==="skipped"))inc("recentSkipped");
        if(!f.length&&fields.some(k=>e[k].at)) {
          const day=new Date(Math.min(...fields.map(k=>Date.parse(e[k].at||"")||Date.now()))+30*86400000).toISOString().slice(0,10);
          const label="due-"+day;prior[label]=(prior[label]||0)+1;
        }
        if(f.includes("phone")&&e.phone.tries?.at(-1)?.source==="tracerfy-dnc")inc("lastDnc");
        if(f.length&&e.phone.status==="failed")inc("failedPhone");
        if(f.length&&e.email.status==="failed")inc("failedEmail");
        if(f.length&&e.person.status==="failed")inc("failedPerson");
        if(!c.phones?.length&&c.person?.name)inc("phoneGapWithName");
        if(!c.emails?.length&&c.person?.name)inc("emailGapWithName");
      }
      if(!phone)inc("noCallable");
      if(!c.phones?.length)inc("noPhone");
      if(!c.emails?.length)inc("noEmail");
      if(!c.phones?.length||!c.emails?.length)inc("missing");
      if(f.includes("phone")&&c.phones?.length)inc("hasData");
      if(f.includes("phone")&&!c.person?.name)inc("needsPersonPhone");
      if(f.includes("email")&&!c.person?.name)inc("needsPersonEmail");
      if(f.includes("phone")&&e.phone.bulkDnc)inc("held");
      if(company)inc("company");
      if(!phone&&!email)inc("neither");
      if(!c.person?.name&&e.person.status==="none")inc("nonePerson");
    }
    return {count:members.length,stats,groups,prior,free:Math.max(0,5-(org.outreachFreeUsed??0)),funded:(org.walletBalanceCents??0)>=36000};
  `);
}
(async()=>{
  await check("config",()=>{const {passStatus,simulatedLookups,bulkDnc,lookupQueue,sources,freeDiscovery,phoneCheckers}=JSON.parse(cli(["run","outreach:readiness"]));return {passStatus,simulatedLookups,bulkDnc,lookupQueue,sources,freeDiscovery,phoneCheckers}});
  await check("scope",target);
  await check("prices",()=>{const v=setting("OUTREACH_PROVIDER_MAX_MICROS"),p=v?JSON.parse(v):{};return {trace:n(p.tracerfy??100000),dnc:n(p["tracerfy-dnc"]??20000),other:Object.keys(p).some(k=>!["opensosdata","tracerfy","tracerfy-dnc"].includes(k)&&n(p[k])>0),sos:n(p.opensosdata??100000)}});
  await check("billing",analytics);
  if(!Number.isInteger(report.billing?.credits))await check("fallback",()=>{const r=JSON.parse(cli(["run","tracerfyBalance:inspect"]));return {credits:n(r.credits)}});
  const data=Buffer.from(JSON.stringify(report));
  for(let i=0;i<data.length;i+=270)console.log("SEALED"+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
})().catch(()=>{process.exitCode=1});
