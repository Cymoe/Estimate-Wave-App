// Reconcile only the pinned, completed screening. No new lookups, orders, or messages.
const {spawnSync} = require("node:child_process");
const pin="defc301c813620034015ef48fe696636bd7b6b1e91d5d188c853fc732fcec2d6";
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
const sha=v=>createHash("sha256").update(v).digest("hex");
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  return read(`
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),organizationId=l.organizationId;
    const b=await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq("organizationId",organizationId).eq("listId",listId)).order("desc").first();
    if(!b||b.listId!==listId)return {missing:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    const totals={count:members.length,phones:0,emails:0,verified:0,owners:0,held:0,previouslyFlagged:0,all:0,unverified:0,duplicates:0},outcomes={};
    let last=b._creationTime;
    const inc=k=>outcomes[k]=(outcomes[k]||0)+1;
    let withUnflagged=0;const retryIds=[],observed=[],prev=new Set(),fresh=new Set(),candidates=new Set(),unflagged=new Set();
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
        last=Math.max(last,r._creationTime);observed.push(r._creationTime);retryIds.push(r._id);
        if(r.screen.phones.some(p=>!p.dnc&&!p.litigator))withUnflagged++;
        for(const p of r.screen.phones){
          totals.held++;candidates.add(p.number);
          if(p.dnc||p.litigator)totals.previouslyFlagged++;
          else unflagged.add(p.number);
        }
      }
    }
    totals.duplicates=[...fresh].filter(x=>prev.has(x)).length;
    return {organizationId,budgetId:b._id,listId,retryIds,observed,withUnflagged,candidates:[...unflagged],totals,outcomes,distinctHeld:candidates.size,unflagged:unflagged.size,from:b._creationTime,to:last};
  `);
}
const report={};
// Only consider the two screening events within the same ledger interval.
async function existing(t){
  if(!t||!t.organizationId||t.totals.owners!==2||t.candidates.length!==2||t.outcomes["Incomplete or inconsistent"]!==2)return;
  if(!Number.isFinite(t.from)||!Number.isFinite(t.to)||t.to<t.from||t.to-t.from>90000)return;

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
      if(nsArray.length!==2||valid!==2||new Set(nsArray.map(digits)).size!==2)continue;
      stats.matching++;
      if(Number.isSafeInteger(d.jobId)&&d.jobId>0)events.add(d.jobId);
    }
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
  report.matched=events.size;
  if(events.size!==1)return;
  return [...events][0];
}
function ensure(ok){if (!ok) throw Error("guard")}
function ready(){
  const config=JSON.parse(cli(['run','outreach:readiness']));
  const ok=!config.simulatedLookups&&config.lookupQueue.running===0&&config.lookupQueue.waiting===0&&
    config.passStatus.every(p=>p.state==="stopped"&&p.inQueue===0)&&
    ["company","individual","general"].every(m=>config.passStatus.some(p=>p.mode===m));
  return {ok,passes:config.passStatus.map(p=>[p.mode,p.total,p.state,p.inQueue])};
}
function credits(){
  const d=JSON.parse(cli(['run','tracerfyBalance:inspect']));
  ensure(d.status==="ok"&&Number.isInteger(d.credits));return d.credits;
}
function ledger(t){
  const {budgetId,listId,organizationId,retryIds,candidates}=t;
  return read(`
    const {budgetId,listId,organizationId,retryIds,candidates}=${JSON.stringify({budgetId,listId,organizationId,retryIds,candidates})};
    const b=await ctx.db.get(budgetId),org=await ctx.db.get(organizationId);
    if(b.listId!==listId||b.organizationId!==organizationId||org.isSample||!org.isActive)throw Error("scope");
    const queue=await ctx.db.query("outreachQueue").withIndex("by_budget",q=>q.eq("budgetId",budgetId)).collect();
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    const originals=new Map(),recovered=new Map(),emails=new Map();
    for(const id of retryIds){
      const r=await ctx.db.get(id);
      if(!r)continue;
      const clean=r.screen.phones.filter(p=>!p.dnc&&!p.litigator);
      if(clean.length!==1||!candidates.includes(clean[0].number))throw Error("candidate");
      originals.set(r.contactId,clean[0].number);
    }
    for(const m of members){
      const c=await ctx.db.get(m.contactId),cell=c.enrichment?.phone;
      if(cell?.budgetId!==budgetId)continue;
      if(c.organizationId!==organizationId||c.enrichment.email?.budgetId!==budgetId)throw Error("owner");
      emails.set(c._id,JSON.stringify([c.emails??[],c.enrichment.email]));
      if(cell.status==="found"&&cell.chargedCents===0&&c.phones?.length===1){
        const p=c.phones[0];
        if(p.dnc===false&&!p.litigator&&candidates.includes(p.number))recovered.set(c._id,p.number);
      }
    }
    const sorted=m=>JSON.stringify([...m].sort(([a],[b])=>a.localeCompare(b)));
    const {capCents,usedMicros,walletCents,callablePhones,verifiedEmails}=b;
    return {capCents,usedMicros,walletCents,callablePhones,verifiedEmails,wallet:org.walletBalanceCents,queued:queue.length,
      remaining:originals.size,restored:recovered.size,owners:emails.size,original:sorted(originals),current:sorted(recovered),email:sorted(emails)};
  `);
}
function coverage(id){
  return read(String.raw`
    const listId=${JSON.stringify(id)},list=await ctx.db.get(listId);
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    const rows=[],seen=new Set(),norm=s=>(s||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
    function street(line){
      const parts=(line||"").split(",").map(p=>p.trim()).filter(Boolean);
      if(parts.length<2)return false;
      const [address,city,...rest]=parts;
      if(!/^\d/.test(address)||/\b(P\.?\s?O\.?\s?BOX|BOX)\b/i.test(address)||/\d/.test(city))return false;
      const words=rest.join(" ").split(/\s+/);
      return words.some(w=>/^[A-Za-z]{2}$/.test(w))||words.some(w=>/^(7[5-9]|885)\d{2,3}(-\d{4})?$/.test(w)&&w.split("-")[0].length===5);
    }
    const entity=s=>/\b(L\.?\s?L\.?\s?C|L\.?\s?L\.?\s?P|INC|LTD|L\.?P|CORP(ORATION)?|COMPANY|CO|TRUST|PROP(ERTY|ERTIES)?|HOLD(ING|INGS)?|PARTNERS(HIP)?|INVEST(MENT|MENTS)?|ENTERPRISES|MANAGEMENT|GROUP|FUND|CAPITAL|VENTURES|REALTY|REAL ESTATE|ASSOCIATES)\b\.?/i.test(s);
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||c.organizationId!==list.organizationId||seen.has(c._id))throw Error("membership");
      seen.add(c._id);
      const a=c.enrichment??{},pp=a.phone?.simulated?[]:(c.phones||[]).filter(p=>p.number.trim()),
        ee=a.email?.simulated?[]:(c.emails||[]).filter(e=>e.email.trim()),name=norm(c.person?.name),
        human=!!name&&!a.person?.simulated&&a.person?.status==="found"&&!entity(c.person.name),
        mail=c.mailing??{},hasMail=!!(mail.address?.trim()&&mail.city?.trim()&&mail.state?.trim()&&mail.zip?.trim());
      const digits=p=>/^1?\d{10}$/.test(p.number.replace(/\D/g,""));
      const tries=[...(a.phone?.tries||[]),...(a.email?.tries||[])];
      rows.push({name,human,company:c.company!==undefined&&!c.kinds.includes("realtor"),hasMail,
        officer:street(c.person?.address),addr:norm(c.person?.address),mail:norm(mail.address),box:/\bbox\b/i.test(mail.address||""),
        mailStreet:!!(mail.address&&/^\d/.test(mail.address.trim())&&mail.city&&mail.state&&!/\bbox\b/i.test(mail.address)),
        via:!!c.person?.via,phone:!!pp.length,email:!!ee.length,ver:ee.some(e=>e.verified===true),
        usable:pp.some(p=>digits(p)&&!p.dnc&&!p.litigator),clear:pp.some(p=>digits(p)&&p.dnc===false&&!p.litigator),
        before:Date.parse(a.person?.at)>Date.parse(a.phone?.at),paused:["skip","not_interested","client","lead","sent"].includes(c.status)||c.email?.state==="opted_out",
        ph:a.phone?.status,em:a.email?.status,tries,
        due:Math.max(...[a.phone,a.email].map(x=>x?.status==="none"&&x.at?Date.parse(x.at)+2592000000:0))});
    }
    const all=X=>X.length, count=(X,f)=>X.filter(f).length,uniq=X=>new Set(X.map(r=>r.name).filter(Boolean)).size;
    const empty=r=>!r.phone&&!r.email,lack=r=>!r.usable&&!r.ver;
    function stats(X){
      return {n:all(X),names:uniq(X),companies:count(X,r=>r.company),phone:count(X,r=>r.phone),email:count(X,r=>r.email),
        both:count(X,r=>r.phone&&r.email),empty:count(X,empty),unflagged:count(X,r=>r.usable),clear:count(X,r=>r.clear),
        verified:count(X,r=>r.ver),noUnflaggedOrVerified:count(X,lack),noExplicitClearOrVerified:count(X,r=>!r.clear&&!r.ver),
        noUsableButPresent:count(X,r=>lack(r)&&!empty(r)),blockedOnly:count(X,r=>lack(r)&&r.phone),unverifiedOnly:count(X,r=>lack(r)&&r.email)};
    }
    function gaps(X){
      const sources={},due={},states={};
      const inc=(o,k)=>o[k]=(o[k]||0)+1;
      for(const r of X){
        const outcomes=new Set();
        for(const a of r.tries)if(["tracerfy","enformion","leadocean","treg","exa","batchdata","tracerfy-dnc","linked","shared","hunter","leadmagic","leadmagic-mobile","opensosdata"].includes(a.source)){
          outcomes.add(a.source+"-"+(a.outcome==="skipped"&&a.note?.startsWith("Missed before")?"prior":a.outcome));
        }
        for(const k of outcomes)inc(sources,k);
        inc(states,[r.ph,r.em].join("/"));
        if(r.due)inc(due,new Date(r.due).toISOString().slice(0,10));
      }
      const other=(r,f)=>rows.some(s=>s.name===r.name&&s.human&&!lack(s)&&f(s));
      return {n:X.length,names:uniq(X),hasMail:count(X,r=>r.hasMail),mailStreet:count(X,r=>r.mailStreet),box:count(X,r=>r.box),
        hasOfficerAddress:count(X,r=>r.addr),officerStreet:count(X,r=>r.officer),newStreet:count(X,r=>!r.officer&&r.mailStreet),
        via:count(X,r=>r.via),paused:count(X,r=>r.paused),nameNewer:count(X,r=>r.before),
        sameName:count(X,r=>other(r,s=>true)),plusAddress:count(X,r=>other(r,s=>!!((s.addr&&s.addr===r.addr)||(s.mail&&s.mail===r.mail)))),
        bothMissedOrPrior:count(X,r=>["tracerfy","enformion"].every(p=>r.tries.some(t=>t.source===p&&(t.outcome==="miss"||t.note?.startsWith("Missed before"))))),
        sources,states,due};
    }
    const named=rows.filter(r=>r.name),human=rows.filter(r=>r.human);
    return {total:stats(rows),named:stats(named),human:stats(human),emptyNamed:gaps(named.filter(empty)),emptyHuman:gaps(human.filter(empty)),lack:gaps(named.filter(lack))};
  `);
}
(async()=>{
  let stage="readiness",t;
  try {
    report.before=ready();ensure(report.before.ok);
    stage="scope"; t=target();
    ensure(t.totals.count===report.before.passes.find(p=>p[0]==="company")[1]&&t.totals.owners===2&&t.totals.held===6&&t.withUnflagged===2&&
      t.retryIds.length===2&&t.unflagged===2&&t.totals.previouslyFlagged===4&&t.outcomes["Incomplete or inconsistent"]===2);
    report.scope=t.totals;
    stage="original";const jobId=await existing(t);
    const {listId,budgetId,retryIds}=t;
    ensure(Number.isSafeInteger(jobId)&&sha(JSON.stringify([jobId,budgetId,listId,[...retryIds].sort()]))===pin);
    stage="ledger";const before=ledger(t);
    ensure(before.queued===0&&before.walletCents===0&&before.restored===0&&before.remaining===2&&before.callablePhones===0&&before.owners===2&&
      before.usedMicros>0&&before.usedMicros<=before.capCents*10000&&Number.isInteger(before.wallet));
    stage="balance";report.creditsBefore=credits();
    stage="preview";
    const recover=apply=>JSON.parse(cli(["run","outreachDnc:recoverCompleted",JSON.stringify({jobId,listId,budgetId,retryIds,apply})]));
    const preview=recover(false);
    ensure(preview.applied===false&&preview.owners===2&&preview.callable===2);
    report.preview=true;
    stage="apply";
    const result=recover(true);
    ensure(result.applied===true&&result.owners===2&&result.callable===2);
    report.applied=true;
    stage="verify";const after=ledger(t);
    report.record={restored:after.restored,remaining:after.remaining,phonesMatch:before.original===after.current,emailMatch:before.email===after.email,
      walletDelta:before.wallet-after.wallet,capCents:after.capCents,usedMicros:after.usedMicros,providerDelta:after.usedMicros-before.usedMicros,
      charges:after.walletCents,callable:after.callablePhones,verified:after.verifiedEmails,queued:after.queued};
    ensure(after.owners===2&&after.restored===2&&after.remaining===0&&before.original===after.current&&before.email===after.email&&
      after.wallet===before.wallet&&after.capCents===before.capCents&&after.usedMicros===before.usedMicros&&after.walletCents===0&&
      after.queued===0&&after.callablePhones===2&&after.verifiedEmails===before.verifiedEmails);
    stage="verify credits";report.creditsAfter=credits();ensure(report.creditsBefore===report.creditsAfter);
    report.verified=true;
  }catch(e){
    report.failedStage=stage;
    if(/^(?:guard|CLI|TypeError|SyntaxError|INVALID|FORBIDDEN|NOT_FOUND|RangeError|Error|ReferenceError)$/.test(e.message))report.failure=e.message;
    process.exitCode=1;
  }
  try{report.after=ready();ensure(report.after.ok)}catch{report.checkFailed=true;process.exitCode=1}
  if(t?.listId)try{report.coverage=coverage(t.listId)}catch{report.coverageFailed=true;process.exitCode=1}
  const data=Buffer.from(JSON.stringify(report));
  for(let i=0;i<data.length;i+=270)console.log("SEALED"+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
})().catch(()=>{process.exitCode=1});
