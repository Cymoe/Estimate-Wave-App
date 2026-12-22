// Read stored counters only. No external lookups, screening, mutations or raw contact output.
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
  return read(String.raw`
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),organizationId=l.organizationId;
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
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
        if(row.phone)inc("pendingPhone");if(row.pending)inc("pendingEmail");
      }
      const e=await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",q=>q.eq("listId",listId).eq("contactId",c._id)).first();
      if(e?.organizationId===organizationId&&e._creationTime>Date.now()-14*86400000)inc("evidence");
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
      if(r?.organizationId===organizationId){
        inc("reviews");
        for(const label of ["Waiting for free capacity","Fields covered","Source unavailable","Free sources exhausted","Awaiting free email verification","Decision maker search interrupted","Company fallback pending","No additional confirmed match"])if(r.result===label)inc(label);
        for(const k of ["oceanCounts","oceanReturned","oceanProbable","oceanConfirmed","oceanSaved","oceanCached","oceanUnstored","oceanEnriched","oceanNoContacts","oceanOverLimit","oceanCapped","oceanNoMatch","oceanSkipped","officerRows","officerSearches","officerError","oceanRows","oceanError","oceanV2","oceanReasonWeakAffiliation","oceanReasonLocation","oceanReasonSuppressed","oceanReasonName","oceanReasonCommonName","oceanPriorSearches","oceanPriorProbable","oceanMissingEmployer","oceanMissingStreetZip"])if(r.stats?.[k]>0)inc(k);
        if(r.at>Date.parse(c.enrichment.phone.at))inc("reviewedLater");
      }
    }
    return {stats,dates,count:members.length,names:names.size,destinations:allMail.size,groups:groups.size,noStreetMail:noStreetMail.size};
  `);
}
const report={};
try{
  const c=JSON.parse(cli(["run","outreach:readiness"]));
  report.stopped=c.passStatus.every(p=>p.state==="stopped"&&!p.inQueue)&&!c.lookupQueue.running&&!c.lookupQueue.waiting;
  report.connected=Object.fromEntries(Object.entries(c.sources).filter(([k])=>["batchdata","hunter","leadmagic","enformion","tracerfy"].includes(k)));
  report.gaps=target();
}catch(e){report.failed=true;process.exitCode=1}
const data=Buffer.from(JSON.stringify(report));
for(let i=0;i<data.length;i+=270)console.log("SEALED"+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
