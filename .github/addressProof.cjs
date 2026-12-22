// Read-only. Re-assess stored profiles locally and count coverage. No provider requests.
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

const sha=v=>createHash("sha256").update(v).digest("hex");
function target(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  if(createHash("sha256").update(id).digest("hex")!=="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1")return {mismatch:true};
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
  const source = readFileSync("convex/lib/skipTrace.ts","utf8");
  const decl = source.slice(source.indexOf("export const STATE_NAMES:"),source.indexOf("const ENTITY =",source.indexOf("export const STATE_NAMES:")));
  const fn = source.slice(source.indexOf("export function streetAddress("),source.indexOf("/** A mailing address that is a street"));
  ensure(decl.length>0 && fn.length>0, "missing parser");
  const parser=ts.transpileModule((decl+fn).replaceAll("export ","").replace("function streetAddress(","function improved("),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
  return read(helpers+parser+String.raw`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${JSON.stringify(id)},l=await ctx.db.get(listId),d=l?.definition;
    if(!l||l.removing||l.archivedAt||l.filling||d.who!=="investor"||d.minParcels!==5||!d.companyOwned||d.county!=="Midland"||l.rowCount!==180)return {badList:true};
    const organizationId=l.organizationId,org=await ctx.db.get(organizationId);
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
    if(members.length!==180||new Set(members.map(m=>m.contactId)).size!==180)return {badCount:true};
    const known=await knownOf(ctx,organizationId),ids=[];
    function street(line){
      const parts=(line||"").split(",").map(p=>p.trim()).filter(Boolean);
      if(parts.length<2)return false;
      const [address,city,...rest]=parts;
      if(!/^\d/.test(address)||/\b(P\.?\s?O\.?\s?BOX|BOX)\b/i.test(address)||/\d/.test(city))return false;
      const words=rest.join(" ").split(/\s+/);
      return words.some(w=>/^[A-Za-z]{2}$/.test(w))||words.some(w=>/^(7[5-9]|885)\d{2,3}(-\d{4})?$/.test(w)&&w.split("-")[0].length===5);
    }


    const counts={members:members.length},review=[],improvedReview=[],inc=k=>counts[k]=(counts[k]||0)+1;
    const budgets=new Set(),released=new Set();
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||c.organizationId!==organizationId||m.organizationId!==organizationId||!c.listIds.includes(listId))return {changed:true};
      const ph=c.phones?.length,em=c.emails?.length,verified=c.emails?.some(e=>e.verified===true),named=c.person?.name.trim(),a=c.enrichment?.email;
      if(ph)inc("anyPhone");if(em)inc("anyEmail");if(verified)inc("verified");
      if(!ph&&!em)inc("empty");
      if(!named)continue;
      inc("named");
      if(!ph&&!em)inc("namedEmpty");
      if(verified)inc("namedVerified");
      if(!ph)inc("namedNoPhone");
      const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
      if(!r||r.organizationId!==organizationId||!["Awaiting free email verification","Company fallback pending"].includes(r.result))continue;
      const p=c.enrichment?.phone;
      if(!p?.at?.startsWith("2026-12-03")||p.status!=="none")continue;
      if(!p.tries?.some(t=>t.source==="tracerfy"&&t.outcome==="miss"))continue;
      inc("group");
      if(a?.at?.startsWith("2026-12-22")&&a.budgetId){
        const b=await ctx.db.get(a.budgetId);
        if(b?.listId===listId&&b?.capCents===0&&b.organizationId===organizationId){
          budgets.add(b._id);inc("inScope");
          if(a.status==="running")inc("working");
          if(a.tries?.some(t=>t.source==="linked"))inc("linked");
          if(a.tries?.some(t=>t.source==="leadocean"))inc("ocean");
          if(a.tries?.some(t=>t.source==="leadocean"&&t.outcome==="hit"))inc("oceanHit");
        }
      }
      if(verified)inc("verifiedHere");
      if(r.stats?.oceanProbable)inc("oldPossible");
      const addr=c.person?.address||"";
      if(improved(addr)){
        inc("parsed");
        if(!street(addr))inc("newParsed");
      }else if(street(addr)){
        inc("lostAddress");
      }
      const e=await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",q=>q.eq("listId",listId).eq("contactId",c._id)).first();
      if(e?.organizationId===organizationId&&e._creationTime>Date.now()-14*86400000&&a?.status!=="running"){
        review.push(c._id);if(improved(addr)&&!street(addr))improvedReview.push(c._id);inc("evidence");if(r.stats?.oceanProbable)inc("priorEvidence");
      }
      const h=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
      if(h?.phone)inc("savedPhones");
      if(h?.pending)inc("pendingEmails");
    }
    let charged=0,used=0;
    for(const id of budgets){const b=await ctx.db.get(id);charged+=b.walletCents;used+=b.usedMicros;}
    return {listId,organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),review,improvedReview,aggregate:{counts,charged,used,budgets:budgets.size}};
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
 const t=target();ensure(t?.aggregate&&actors.has(sha(t.operator)),"scope");
 report.snapshot=t.aggregate;
 const c=ready();report.land=landStopped(c);report.queue=c.lookupQueue;
 ensure(report.land && t.aggregate.counts.group===43 && t.review.length===21,"scope changed");
 const stats=report.results={},updated=report.updated={};
 for (const contactId of t.review) {
   const r=JSON.parse(cli(["run","--identity",json({subject:t.userId}),"skipTrace:reviewSavedOcean",json({organizationId:t.organizationId,companyListId:t.listId,contactId})]));
   const row=r.rows[0];
   if(!row||row.contactId!==contactId||!row.stats.oceanCached)continue;
   for (const counters of (t.improvedReview.includes(contactId)?[stats,updated]:[stats])) {
     const inc=k=>counters[k]=(counters[k]||0)+1;
     inc("checked");
     for(const [k,v] of Object.entries(row.stats))if(v>0&&/^ocean(?:Reason[A-Za-z]+|Probable|Confirmed|Rejected|Capped|MissingStreetZip|MissingEmployer|ScopeChanged|Omitted|MoreTotal|Cursor|Depth|InvalidPage|SizeChanged)$/.test(k))inc(k);
     if(Object.keys(row.stats).some(k=>k.endsWith("_signal_filingAddress")&&row.stats[k]>0))inc("filingMatch");
   }
 }
 report.unavailable=t.review.length-(stats.checked||0);
 const final=ready();
 report.landAfter=landStopped(final);report.queueAfter=final.lookupQueue;
}catch(e){report.failed=true;process.exitCode=1}
seal("SEALED",report);
