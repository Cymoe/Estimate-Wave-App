// Read stored counters only. No external lookups, screening, mutations or raw contact output.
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
    const known=await knownOf(ctx,organizationId);
    const passes=await ctx.db.query("outreachFreePasses").withIndex("by_org",q=>q.eq("organizationId",organizationId)).collect();
    const land=new Set(),phones=new Set(),rows=[],pc={},shapes={},ranks={};
    for(const p of passes.filter(p=>!p.companyListId))for(const id of [...p.ids,...p.deferred,...p.missing,...p.screen,...p.emailOnly])land.add(id);
    const shape=line=>line.trim().toUpperCase().replace(/\b(?:P\.?\s*O\.?\s*BOX|BOX)\b/g,"@").replace(/\b(?:STE|SUITE|APT|UNIT|BLDG|FLOOR|FL)\b/g,"~").replace(/\b[A-Z]{2}\b/g,"!").replace(/[A-Z]+/g,"W").replace(/\d{5}(?:-\d{4})?$/g,"Z").replace(/\d+/g,"N").replace(/[^W!N ~,@#.Z-]/g,"?").slice(0,75);
    function street(line){
      const parts=(line||"").split(",").map(p=>p.trim()).filter(Boolean);
      if(parts.length<2)return false;
      const [address,city,...rest]=parts;
      if(!/^\d/.test(address)||/\b(P\.?\s?O\.?\s?BOX|BOX)\b/i.test(address)||/\d/.test(city))return false;
      const words=rest.join(" ").split(/\s+/);
      return words.some(w=>/^[A-Za-z]{2}$/.test(w))||words.some(w=>/^(7[5-9]|885)\d{2,3}(-\d{4})?$/.test(w)&&w.split("-")[0].length===5);
    }
    const stats={},dates={},names=new Set(),allMail=new Set(),groups=new Set(),noStreetMail=new Set();
    const inc=k=>stats[k]=(stats[k]||0)+1;
    const norm=s=>(s||"").trim().toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
    const seen=new Set();
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||c.organizationId!==organizationId||seen.has(c._id))throw Error("scope");
      seen.add(c._id);
      if(!c.person?.name.trim()||c.phones?.length||c.emails?.length)continue;
      inc("empty");
      const cells=cellsOf(c);
      const blocked=!!(c.leadId||c.clientId||c.afterLookup||c.email?.state==="opted_out"||["lead","client","skip","not_interested","done"].includes(c.status)||knownFor(c,known));
      if(blocked)inc("excluded");
      if(land.has(c._id))inc("landOverlap");
      if(cells.phone.status==="none"&&cells.email.status==="none")inc("priorNone");
      const retry=await ctx.db.query("outreachDncRetries").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(retry)inc("pendingRetry");
      const s=shape(c.person.address||"");
      if(!street(c.person.address))shapes[s]=(shapes[s]||0)+1;
      const name=norm(c.person.name),mail=c.mailing,addr=c.person.address||"";
      const mkey=norm([mail.address,mail.city,mail.state,mail.zip].join(" "));
      names.add(name);allMail.add(mkey);groups.add(name+"|"+mkey);
      const p=c.person.name.replace(/\b(ET ?AL|ETUX|ET ?VIR|TRUSTEES?|JR|SR|II|III)\b\.?/gi," ").replace(/[&,]/g," ").trim().split(/\s+/);
      if(p.length<2||p[0].replace(/\./g,"").length===1||p.at(-1).replace(/\./g,"").length===1)inc("shortName");
      if(/,/.test(c.person.name))inc("commaInName");
      if(!street(addr)){
        noStreetMail.add(mkey);
        if(/\bbox\b/i.test(addr))inc("officerBox");
        else if(/^\d/.test(addr.trim()))inc("streetLike");
        else inc("otherAddress");
        if(c.property?.address)inc("propertyFallbackAvailable");
      }else if(norm(addr).includes(norm(mail.address)))inc("sameStreet");
      const acts=new Set();
      for(const field of ["phone","email"]){
        const cell=c.enrichment?.[field];
        if(cell?.at){const k=field+"-"+cell.at.slice(0,10);dates[k]=(dates[k]||0)+1}
        for(const t of cell?.tries||[])if(["batchdata","hunter","leadmagic","leadmagic-mobile"].includes(t.source)&&t.outcome==="skipped")acts.add(t.source+(t.note==="Not connected"?"Disconnected":"OtherSkip"));
      }
      for(const k of acts)inc(k);
      const row=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(row?.organizationId===organizationId&&row.identity===JSON.stringify([c.key,c.name,c.company,mail.address,mail.city,mail.state,mail.zip])&&row._creationTime>Date.now()-90*86400000){
        if(row.phone){
          inc("pendingPhone");phones.add(row.phone.number);
          if(blocked||row.phone.dnc||row.phone.litigator||!/^\d{10}$/.test(row.phone.number))inc("flagged");
          if(land.has(c._id))inc("landPhone");
          if(row.pending)inc("both");
        }
        if(row.pending)inc("pendingEmail");
        if(row._creationTime>Date.now()-14*86400000)inc("freshCandidate");
      }
      const e=await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",q=>q.eq("listId",listId).eq("contactId",c._id)).first();
      if(e?.organizationId===organizationId&&e._creationTime>Date.now()-14*86400000)inc("evidence");
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
      if(r?.organizationId===organizationId){
        inc("reviews");
        if(r.stats?.oceanProbable){
          if(r.stats.oceanCapped)inc("probableCapped");
          for(const [k,n] of Object.entries(r.stats))if(n>0&&/^oceanReason[A-Za-z]+$/.test(k))ranks[k]=(ranks[k]||0)+1;
        }
        for(const label of ["Waiting for free capacity","Fields covered","Source unavailable","Free sources exhausted","Awaiting free email verification","Decision maker search interrupted","Company fallback pending","No additional confirmed match"])if(r.result===label)inc(label);
        for(const k of ["oceanCounts","oceanReturned","oceanProbable","oceanConfirmed","oceanSaved","oceanCached","oceanUnstored","oceanEnriched","oceanNoContacts","oceanOverLimit","oceanCapped","oceanNoMatch","oceanSkipped","officerRows","officerSearches","officerError","oceanRows","oceanError","oceanV2","oceanReasonWeakAffiliation","oceanReasonLocation","oceanReasonSuppressed","oceanReasonName","oceanReasonCommonName","oceanPriorSearches","oceanPriorProbable","oceanMissingEmployer","oceanMissingStreetZip"])if(r.stats?.[k]>0)inc(k);
        if(r.at>Date.parse(c.enrichment.phone.at))inc("reviewedLater");
      }
    }
    const hold=(await ctx.db.query("sourceCredit").withIndex("by_source",q=>q.eq("source","tracerfy")).first());
    const prev=passes.find(p=>p.companyListId===listId);
    const totalBudget=await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq("organizationId",organizationId).eq("listId",listId)).order("desc").first();
    return {hasOceanLedger:!!(await ctx.db.query("outreachOceanUsage").first()),priorReserved:prev?.stats?.oceanReserved??0,shapes,ranks,freeRemaining:Math.max(0,5-(org.outreachFreeUsed||0)),walletEnough:(org.walletBalanceCents||0)>=200*stats.empty,hold:!!hold,
      prior:prev&&{state:prev.state,total:prev.total,round:prev.round,remaining:prev.ids.length-prev.cursor,waiting:prev.deferred.length,queued:prev.savedChecks?.queue.length||0},
      provider:totalBudget&&{cap:totalBudget.capCents,used:totalBudget.usedMicros},uniquePhones:phones.size,stats,dates,count:members.length,names:names.size,destinations:allMail.size,groups:groups.size,noStreetMail:noStreetMail.size};
  `);
}
const report={};
try{
  const c=JSON.parse(cli(["run","outreach:readiness"]));
  report.stopped=c.passStatus.every(p=>p.state==="stopped"&&!p.inQueue)&&!c.lookupQueue.running&&!c.lookupQueue.waiting;
  report.connected=Object.fromEntries(Object.entries(c.sources).filter(([k])=>["batchdata","hunter","leadmagic","enformion","tracerfy"].includes(k)));
  report.gaps=target();report.bulk=c.bulkDnc;report.free=c.freeDiscovery;report.starter=c.starterSearch;
}catch(e){report.failed=true;process.exitCode=1}
const data=Buffer.from(JSON.stringify(report));
for(let i=0;i<data.length;i+=270)console.log("SEALED"+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
