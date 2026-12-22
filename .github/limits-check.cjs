// Read only. Do not send or search for any contacts.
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
      return {outcomes,usage,dncClean:n(data.usage.find(s=>s.service_key==="dnc.batch")?.clean),credits:n(b.credits),negative:n(b.negative_credits),auto:bool(auto?.enabled),threshold:n(auto?.threshold),hasPayment:bool(auto?.has_payment_method),rates};
    } catch {outcomes.push(0)}
  }
  return {outcomes};
}
const runKey="outreach-d35c145e-725a-434c-9397-8f366472ffa0";
const sha=v=>createHash("sha256").update(v).digest("hex");
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  return read(`
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),organizationId=l.organizationId;
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_run",q=>q.eq("organizationId",organizationId).eq("runKey",${JSON.stringify(runKey)})).unique();
    if(!b||b.listId!==listId)return {missing:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    const totals={count:members.length,phones:0,emails:0,verified:0,owners:0,held:0,previouslyFlagged:0,all:0,unverified:0,duplicates:0},outcomes={};
    let last=b._creationTime;
    const inc=k=>outcomes[k]=(outcomes[k]||0)+1;
    const observed=[],prev=new Set(),fresh=new Set(),candidates=new Set(),unflagged=new Set();
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(c.organizationId!==organizationId)throw Error("org");
      if(c.phones?.length)totals.phones++;
      if(c.emails?.length)totals.emails++;
      if(c.emails?.some(e=>e.verified===true))totals.verified++;
      const match=c.enrichment?.phone?.budgetId===b._id&&c.enrichment?.email?.budgetId===b._id;
      for(const e of c.emails??[])if(e.email?.trim())(match?fresh:prev).add(e.email.trim().toLowerCase());
      if(!match)continue;
      totals.owners++;
      for(const e of c.emails??[]){totals.all++;if(e.verified!==true)totals.unverified++}
      const phone=c.enrichment.phone,email=c.enrichment.email;
      if(phone.error){
        const msg=phone.error;
        const known=["Missing or untrusted","Invalid phone","Incomplete or inconsistent","Missing bulk DNC","Invalid Tracerfy","Unexpected Tracerfy","Tracerfy returned different","Submission unconfirmed","Could not read","Bulk Do Not Call screening timed","Bulk Do Not Call screening failed","Provider spending cap","Incomplete Do Not Call","Tracerfy bulk DNC: HTTP"];
        const err=known.find(k=>msg.startsWith(k));
        inc(err??"nonstandard");
        if(msg.includes("HTTP "))inc((msg.match(/HTTP [0-9]{3}/)||["unknown"])[0]);
      }
      const tries=email.tries||[];
      for(const a of tries)if(["tracerfy","treg","emailvalidation","bouncelayer","zerobounce","reoon","enformion","leadocean"].includes(a.source))inc(a.source+"-"+a.outcome);
      const r=await ctx.db.query("outreachDncRetries").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(r&&r._creationTime>=b._creationTime){
        last=Math.max(last,r._creationTime);observed.push(r._creationTime);
        for(const p of r.screen.phones){
          totals.held++;candidates.add(p.number);
          if(p.dnc||p.litigator)totals.previouslyFlagged++;
          else unflagged.add(p.number);
        }
      }
    }
    totals.duplicates=[...fresh].filter(x=>prev.has(x)).length;
    return {organizationId,observed,candidates:[...unflagged],totals,outcomes,distinctHeld:candidates.size,unflagged:unflagged.size,from:b._creationTime,to:last};
  `);
}
const report={};
// Only consider the two screening events within the same ledger interval.
async function existing(t){
  if(!t||!t.organizationId||t.totals.owners!==2||t.candidates.length!==2||t.outcomes["Incomplete or inconsistent"]!==2)return;
  if(!Number.isFinite(t.from)||!Number.isFinite(t.to)||t.to<t.from||t.to-t.from>90000)return;
  const start=BigInt(Math.floor(t.from))*1000000n, stop=BigInt(Math.ceil(t.to))*1000000n;
  const events=new Set();
  const digits=value=>String(value).replace(/\D/g,"").replace(/^1(?=\d{10}$)/,"");
  t.candidates=t.candidates.map(digits);
  report.heldTimeGap=Math.round(Math.max(...t.observed)-Math.min(...t.observed));
  report.numbers=[];
  const order=new Map();
  report.shapes=[];
  function matchRows(body){
    if(!Array.isArray(body.values))return;
    const stats={count:body.values.length,phases:0,withJob:0,matching:0,deleted:0,own:0,inRange:0};
    report.shapes.push(stats);
    for(const record of body.values){
      const d=record?.value??record;
      if(!d||d._deleted){stats.deleted++;continue}
      if(!["gathering","submitting","polling","settling"].includes(d.phase))continue;
      stats.phases++;
      if(d.organizationId!==t.organizationId)continue;
      stats.own++;
      if(!(d._creationTime>=t.from&&d._creationTime<=t.to))continue;
      stats.inRange++;
      if(Number.isSafeInteger(d.jobId)&&d.jobId>0)stats.withJob++;
      if(!Number.isSafeInteger(d.jobId)||d.jobId<=0)continue;
      let ns=d.numbers;
      if(typeof ns==="string"&&ns.startsWith("["))try{ns=JSON.parse(ns)}catch{}
      const nsArray=Array.isArray(ns)?ns:[];
      const valid=nsArray.filter(x=>t.candidates.includes(digits(x))).length;
      report.numbers.push({phase:d.phase,kind:typeof ns,count:nsArray.length,valid});
      if(!nsArray.length||valid!==nsArray.length)continue;
      stats.matching++;
      if(Number.isSafeInteger(d.jobId)&&d.jobId>0)events.add(d.jobId);
    }
  }
  let cursor=start;
  for(let page=0;page<3&&cursor<=stop;page++){
    const url=new URL("https://basic-owl-573.convex.cloud/api/document_deltas");
    url.searchParams.set("cursor",String(cursor));url.searchParams.set("tableName","outreachDncBatches");url.searchParams.set("format","json");
    const delta=await fetch(url,{method:"GET",headers:{Authorization:"Convex "+key,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});
    report.history=delta.status;
    if(!delta.ok)return;
    const body=await delta.json();
    if(!Array.isArray(body.values))return;
    matchRows(body);
    if(!body.hasMore||!body.cursor||BigInt(body.cursor)<=cursor)break;
    cursor=BigInt(body.cursor);
  }
  if(events.size<2 && t.observed.length===2){
    report.snapshots=[];
    for(const stop of t.observed) {
      const ts=BigInt(Math.floor(stop-1500))*1000000n;
      const url=new URL("https://basic-owl-573.convex.cloud/api/list_snapshot");
      url.searchParams.set("snapshot",String(ts));url.searchParams.set("tableName","outreachDncBatches");url.searchParams.set("format","json");
      const response=await fetch(url,{method:"GET",headers:{Authorization:"Convex "+key,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});
      report.snapshots.push(response.status);
      if(!response.ok)break;
      const body=await response.json();
      matchRows(body);
    }
  }
  if(events.size!==2){
    const snapshots=[];
    for(const ts of t.observed){
      const url=new URL("https://basic-owl-573.convex.cloud/api/list_snapshot");
      url.searchParams.set("snapshot",String(BigInt(Math.floor(ts-1500))*1000000n));url.searchParams.set("tableName","outreachDncBatches");url.searchParams.set("format","json");
      const r=await fetch(url,{method:"GET",headers:{Authorization:"Convex "+key,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});
      if(!r.ok)return;
      const rows=(await r.json()).values?.filter(d=>d.organizationId===t.organizationId&&d._creationTime>=t.from&&d._creationTime<=t.to&&d.phase==="polling"&&Number.isSafeInteger(d.jobId)&&d.jobId>0);
      if(rows?.length===1)snapshots.push(rows[0].jobId);
    }
    if(new Set(snapshots).size===2)for(const id of snapshots)events.add(id);
  }
  report.matched=events.size;
  if(events.size!==2)return;
  const token=(setting("Tracerfy")||setting("TRACERFY_API_KEY")).trim();
  if(!token)return;
  const matches=[];
  for(const id of events){
    const r=await fetch("https://www.tracerfy.com/v2/api/dnc/queue/"+id,{method:"GET",redirect:"manual",headers:{Authorization:"Bearer "+token,Accept:"application/json"},signal:AbortSignal.timeout(12000)});
    report.check=r.status;
    if(!r.ok)return;
    const j=await r.json();
    if(j.id===id&&j.pending===false)matches.push(j);
  }
  report.count=matches.length;
  if(matches.length!==2)return;
  report.files=[];
  report.checks=matches.map(j=>[n(j.phones_checked),n(j.phones_clean),typeof j.phones_checked,typeof j.phones_clean]);
  for(const j of matches){
    const url=new URL(j.download_url);
    if(url.protocol!=="https:"||url.username||url.password||!["tracerfy.com","www.tracerfy.com","tracerfy.nyc3.cdn.digitaloceanspaces.com","tracerfy.nyc3.digitaloceanspaces.com"].includes(url.host))continue;
    const file=await fetch(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(12000)});
    if(!file.ok)continue;
    const text=(await file.text()).replace(/^\uFEFF/,"").trim();
    const [header,row,...other]=text.split(/\r?\n/);
    if(other.length||!row) {report.files.push({extraRows:other.length,empty:!row});continue}
    const fmt=s=>s.replace(/^"|"$/g,"").trim().toLowerCase();
    const titles=header.split(",").map(fmt), cells=row.split(",").map(fmt);
    const number=cells[titles.indexOf("phone")]?.replace(/\D/g,"").slice(-10);
    const matching=!!number&&t.candidates.includes(number);
    const matchIndex=cells.findIndex(x=>t.candidates.includes(digits(x)));
    if(matching)t.candidates=t.candidates.filter(x=>x!==number);
    const allowed=["phone","label","national_dnc","state_dnc","state_dnc_list","litigator","is_clean","phone_type","dma"];
    const label=v=>["true","false","1","0","y","n","yes","no","[]","none","null","-",""].includes(v)?v:"other";
    report.files.push({matching,matchIndex,boolCounts:[typeof j.phones_checked,typeof j.phones_clean],headers:titles.map(k=>allowed.includes(k)?k:"other"),columns:cells.length,flags:titles.map((k,i)=>allowed.includes(k)&&!["phone","label","phone_type"].includes(k)?label(cells[i]):"-"),clean:n(j.phones_clean)});
  }
}
(async()=>{
  let t;
  try{t=target();const {organizationId,observed,candidates,...aggregate}=t;report.scope=aggregate}catch{report.targetFailed=true}
  try{await existing(t)}catch{report.resultReadFailed=true}
  try{report.billing=await analytics()}catch{report.accountFailed=true}
  try{const r=JSON.parse(cli(["run","outreach:readiness"]));report.passes=r.passStatus;report.queue=r.lookupQueue}catch{report.checkFailed=true}
  const data=Buffer.from(JSON.stringify(report));
  for(let i=0;i<data.length;i+=270)console.log("SEALED"+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
})().catch(()=>{process.exitCode=1});
