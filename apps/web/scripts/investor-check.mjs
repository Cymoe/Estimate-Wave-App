import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('OUTREACH',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','freePass:status','freePass:checkLeadOcean','freePass:runLeadOcean'].includes(name),'Unsupported operation');
  const options=user?['--identity',json({subject:user})]:[];
  const r=spawnSync('../../node_modules/.bin/convex',['run',...options,name,typeof args==='string'?args:json(args)],
    {encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0) {
    const diagnosis=(r.stderr??'').match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|[0-9]+ (?:MiB|bytes)|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments|already active/ig);
    output('diagnosis',{name,exit:r.status,diagnosis,code:r.error?.code}); throw Error('Convex request failed');
  }
  if(!r.stdout.trim() && ["freePass:status","freePass:runLeadOcean"].includes(name))return null;
  try{return JSON.parse(r.stdout)}catch{throw Error('Unexpected reply')}
}
const read=q=>run('--inline-query',q);
const base=`
 const ids=${json(ids)}, bounds=[[5,50],[0.9,1.1]];
 const lists=await Promise.all(ids.map(x=>ctx.db.get(x)));
 if(lists.some((l,i)=>!l || l.removing || l.archivedAt || l.filling || l.organizationId!==lists[0].organizationId ||
   l.definition.county!=="Midland" || l.definition.who!=="land" || l.definition.unimproved!==true ||
   l.definition.minParcelAcres!==bounds[i][0] || l.definition.maxParcelAcres!==bounds[i][1]))return null;
 const org=await ctx.db.get(lists[0].organizationId);
 if(!org?.isActive||org.name!=="Myles Webb"||org.isSample)return null;
 const organizationId=org._id;
 const user=await ctx.db.get(lists[0].createdBy);
 if(!user || !/^myles( webb)?$/i.test(user.name?.trim()??'') || lists[1].createdBy!==user._id)return null;
 const membership=await ctx.db.query('memberships').withIndex('by_organization_and_user',q=>q.eq('organizationId',organizationId).eq('userId',user._id)).first();
 if(membership?.role!=='owner' && user.role!=='super_admin')return null;
`;
import ts from "typescript";
import { readFileSync } from "node:fs";
const lib=file=>readFileSync("convex/lib/"+file+".ts","utf8");
const snippet=(code,start,end)=>{ const i=code.indexOf(start),j=code.indexOf(end,i);check(i>=0&&j>i,"Source changed");return code.slice(i,j); };
const trace=lib("skipTrace");
const tests=[
  snippet(trace,"export const isCompanyName =","/** Who runs"),
  snippet(lib("ownerSearch"),"export function individual(","type SearchIdentity ="),
  lib("ownerAge")
].join("\n").replaceAll("export ","");
const logic=ts.transpileModule(tests,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
const main=readFileSync("convex/outreach.ts","utf8");
const extra=[
 snippet(main,"const LOCKED:","/**\n * Whether the contact"),
 snippet(main,"const NAME_FILLER","/** The county an owner"),
 snippet(main,"export const isSampleRun","/** An owner filled"),
 snippet(main,"export const freeIdentity","export async function savedFreeCandidate"),
 snippet(readFileSync("convex/freePass.ts","utf8"),"export function eligible(","export const needs =")
].join("\n").replaceAll("export ","");
const rules=logic+ts.transpileModule(extra,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
const helpers=ts.transpileModule([snippet(lib("individualProviders"),"export function validPhone(","\n}\nexport function validEmail")+"\n}",snippet(lib("individualProviders"),"export function validEmail(","\n}")+"\n}",snippet(trace,"export function splitName(","const digits ="),snippet(trace,"export const STATE_NAMES:","const ENTITY ="),snippet(lib("emailOutreach"),"export const isSampleAddress","export type NotEmailed")].join("\n").replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
const scope=read(base+`
 const investors=(await ctx.db.query("outreachLists").withIndex("by_organization",q=>q.eq("organizationId",organizationId)).collect()).filter(l=>!l.removing&&l.definition.who==="investor");
 const used=(await ctx.db.query("outreachLiteUsage").withIndex("by_month",q=>q.eq("month",new Date().toISOString().slice(0,7))).first())?.reserved??0;
 return {organizationId,userId:user._id,used,investors:investors.map(l=>({id:l._id,title:l.title,def:l.definition,rows:l.rowCount,total:l.total,archived:!!l.archivedAt,filling:!!l.filling,done:l.done}))};
`);
check(scope,"Wrong organization");
const {organizationId,userId,used,investors}=scope;
const l=investors.find(l=>l.id==="v57bz18cn02hfbh949g3ray7y58jaabp");
check(l&&l.def.minParcels===5&&l.def.county==="Midland"&&l.def.companyOwned===true&&l.rows===180&&!l.archived&&!l.filling,"List mismatch");
const target={organizationId,companyListId:l.id};
const status=()=>run("freePass:status",target,userId);
function coverage(){
 const summary=read(base+helpers+rules+`
 const listId=${json(l.id)};
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
 const known=await knownOf(ctx,organizationId);
 const reported=new Set(),searched=new Set(),gotPages=new Set(),skips=new Set(),newPhones=new Set(),newEmails=new Set(),newHeld=new Set(),gapNames=new Set(),identities=new Set();
 const ocean=Object.fromEntries(["reviewed","searched","unclear","emails","phones","pending","matched","unmatched","uniquePhones","uniqueEmails","uniquePending","uniqueContacted","uniqueMatched"].map(k=>[k,new Set()]));
 const stats={},contactIds=[],emails=new Set(),verifiedEmails=new Set();
 for(const m of members){
  const c=await ctx.db.get(m.contactId);
  if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return null;
  contactIds.push(c._id);
  const cells=cellsOf(c),identity=freeIdentity(c);
  const candidate=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
  const cached=candidate&&candidate.organizationId===organizationId&&candidate.identity===identity&&candidate._creationTime>Date.now()-90*86400000?candidate:null;
  const company=c.company!==undefined&&!c.kinds.includes("realtor");
  const person=individual(c);
  const allowed=eligible(c,{organizationId})&&!knownFor(c,known);
  const email=addressFor(c.emails),phone=c.phones?.some(p=>!p.dnc&&!p.litigator);
  const verified=email&&c.emails.some(e=>e.email.trim().toLowerCase()===email&&e.verified===true);
  const readyPhone=c.phones?.some(e=>!e.dnc&&!e.litigator&&e.grade!=="F"&&validPhone(e.number));
  const goodEmail=c.emails?.some(e=>e.verified===true&&e.nameMatch!==false&&e.grade!=="F"&&validEmail(e.email)&&!isSampleAddress(e.email));
  const op=!readyPhone&&!cached?.phone;
  const oe=!goodEmail;
  const age=c.ownerBirth?.identity===identity&&c.ownerBirth.year;
  if(email)emails.add(email);
  if(verified)verifiedEmails.add(email);
  const report=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
  const current=report?.cycle===1797894613534&&report.organizationId===organizationId;
  if(current && report.stats.officerRows){
    const key=norm(c.person.name.trim().replace(/^([^,]+),\\s*(.+)$/, "$2 $1"));
    reported.add(key);
    if(report.stats.officerPlanned)searched.add(key);
    if(report.stats.officerWithPages)gotPages.add(key);
    if(report.stats.officerUnclear)skips.add(key);
    if(report.stats.officerHeld&&cached?.phone)newPhones.add(cached.phone.number);
    if(report.stats.officerVerified&&c.emails?.[0]?.verified)newEmails.add(c.emails[0].email);
    if(report.stats.officerPending&&cached?.pending)newHeld.add(cached.pending.email);
  }
  if(current&&report.stats.oceanRows&&c.person?.name){
    const who=norm(c.person.name.trim().replace(/^([^,]+),\\s*(.+)$/, "$2 $1"));
    const s=report.stats;
    ocean.reviewed.add(who);
    if(s.oceanSearches||s.oceanReuse)ocean.searched.add(who);
    if(s.officerUnclear && !s.oceanSearches && !s.oceanReuse)ocean.unclear.add(who);
    if(s.oceanNoMatch)ocean.unmatched.add(who);
    if(s["candidate-LeadOcean"])ocean.matched.add(who);
    if(s.oceanVerified || s.oceanHeld || s.oceanPending)ocean.uniqueMatched.add(who);
    if(s.oceanVerified || s.oceanHeld)ocean.uniqueContacted.add(who);
    if(s.oceanVerified){
      ocean.emails.add(who);
      for(const e of c.emails??[])if(e.source==="LeadOcean"&&e.verified)ocean.uniqueEmails.add(e.email.trim().toLowerCase());
    }
    if(s.oceanHeld&&cached?.phone?.source==="LeadOcean"){ocean.phones.add(who);ocean.uniquePhones.add(cached.phone.number);}
    if(s.oceanPending&&cached?.pending?.source==="LeadOcean"){ocean.pending.add(who);ocean.uniquePending.add(cached.pending.email);}
  }
  const fresh=cached&&cached._creationTime>=1797894613534;
  const target=allowed&&c.person?.name&&(oe||op);
  const a=c.person?.address||"";
  if(target){
    const name=norm(c.person.name.trim().replace(/^([^,]+),\\s*(.+)$/, "$2 $1"));
    gapNames.add(name);identities.add(name+"|"+norm(a));
  }
  const data={officerReview:current&&report.stats.officerRows,officerAddress:target&&a,officerPO:target&&/P\\.?\\s*O\\.?\\s*Box/i.test(a),officerAgent:target&&/agent/i.test(c.person.title),officerZip:target&&/\\d{5}(-\\d{4})?$/.test(a),officerNeedP:target&&op,officerNeedE:target&&oe,officerQueued:target&&cached?.pending,newPhoneRecords:fresh&&cached.phone,newHeldEmailRecords:fresh&&cached.pending,newCandidateRecords:fresh&&(cached.phone||cached.pending),review:current,waiting:current&&report.result==="Waiting for free capacity",noHit:current&&report.result==="Free sources exhausted",unavailable:current&&report.result==="Source unavailable",total:true,readyPhone,goodEmail,bothReady:readyPhone&&goodEmail,managerGap:allowed&&c.person?.name&&(oe||op),eligibleComplete:allowed&&c.person&&!(oe||op),under5:c.properties<5,shared:c.listIds.length>1,senior:c.ageHints?.identity===identity&&c.ageHints?.seniorRoll,birth:age,band:c.ageHints?.identity===identity&&c.ageHints?.band,manager:c.person?.name,hasEmail:c.emails?.length,invalid:c.emails?.some(e=>e.verified===false),unsure:c.emails?.some(e=>e.checked==="unknown"),email,verified,hasPhone:c.phones?.length,callOk:phone,both:email&&phone,neither:!email&&!phone,verifiedBoth:verified&&phone,simulated:isSampleRun(c)||Object.values(cells).some(x=>x?.simulated)||email&&isSampleAddress(email),pending:cached?.pending,hidden:cached?.phone,eligible:allowed,needEmail:allowed&&oe,needPhone:allowed&&op,canSearch:allowed&&person&&searchIdentity(c),freeGap:allowed&&((company&&(!c.person||op||oe))||(person&&searchIdentity(c)&&(op||oe))),newSearch:allowed&&person&&searchIdentity(c)&&!cached?.pending&&c.freeSearch?.identity!==identity,invalidOnly:!email&&c.emails?.length,mail:c.mailing.address&&c.mailing.city&&c.mailing.state&&c.mailing.zip};
  for(const group of ["all",company?"business":person?"person":"uncertain"]){
   const t=stats[group]??={};
   for(const [k,v] of Object.entries(data))t[k]=(t[k]??0)+(v?1:0);
  }
 }
 return {contactIds,stats,ocean:Object.fromEntries(Object.entries(ocean).map(([k,v])=>[k,v.size])),officers:{reported:reported.size,searched:searched.size,gotPages:gotPages.size,
 skippedNames:skips.size,distinctNewPhones:newPhones.size,distinctNewEmails:newEmails.size,distinctPending:newHeld.size},names:gapNames.size,identities:identities.size,distinctAddresses:emails.size,verifiedPrimary:verifiedEmails.size};
 `);
 check(summary&&summary.contactIds.length===l.rows,"Membership changed");
 const {contactIds,...totals}=summary;

 check(new Set(contactIds).size===180 && totals.stats.business?.total===180 && !totals.stats.all.under5 && !totals.stats.all.simulated, "Scope mismatch");
 const data={...totals.stats.all,names:totals.names,identities:totals.identities,distinctAddresses:totals.distinctAddresses,verifiedPrimary:totals.verifiedPrimary,ocean:totals.ocean};
 output("coverage",data);
 return data;
}
function progress(){
 const p=status();
 check(p?.total===180&&p.savedChecks&&p.treg&&!p.automatic&&!p.screened&&!p.submitted&&!p.totalCents,"Unexpected pass");
 check(p.cycle===1797894613534 && p.verifiers.every(v=>["Email-Validation.org","BounceLayer","Reoon","Treg"].includes(v)),"Wrong investor pass");
 const stats=Object.fromEntries(Object.entries(p.stats??{}).filter(([k])=>k.startsWith("ocean")||k.includes("LeadOcean")||k.startsWith("verifier-")||["officerNames","officerRows","officerError","officerBlocked","officerRejectedEmail","officerUnclear","officerAlreadyHeld"].includes(k)));
 output("investors",{state:p.state,generation:p.generation,wake:p.wake,total:p.total,updated:p.updated,screened:p.screened,submitted:p.submitted,totalCents:p.totalCents,ocean:p.leadOcean,stats});
 return p;
}
let p=progress();
check(p.cycle===1797894613534,"Unexpected discovery cycle");
for(const [automatic,total] of [[false,1963],[true,1352]]){
 const p=run("freePass:status",{organizationId,automatic},userId);
 output("land",{automatic,total:p?.total,state:p?.state,completed:p?.completed,starter:p?.starter});
 check(p?.state==="stopped"&&p.total===total&&!p.batchOpen,"Land not paused");
}
p=progress();
check(p.cycle===1797894613534,"Unexpected discovery cycle");
const baseline=coverage();
const audit=read(base+`
 const p=await ctx.db.get(${json(p.passId)});
 if(!p||p.organizationId!==organizationId||p.companyListId!==${json(l.id)})return null;
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",p.companyListId)).collect();
 const m=new Set(members.map(r=>r.contactId));
 const refs=[...(p.officers?.groups.flat()??[]),...p.ids,...p.deferred,...p.screen,...p.missing,...p.emailOnly,...p.savedChecks.queue.flatMap(r=>r.contacts)];
 const ledger=await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 const dnc=await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 const exa=await ctx.db.query("sourcePace").withIndex("by_source",q=>q.eq("source","exa-keyless")).first();
 return {oceanRemaining:p.oceanRemaining?.length??0,officerIndex:p.officers?.index,officerGroups:p.officers?.groups.length,nextInvestorCount:p.ids.length-p.cursor,recheckInvestors:new Set(p.savedChecks.queue.filter(x=>x.recheck).flatMap(x=>x.contacts)).size,cycle:p.cycle,keylessNext:exa?.nextAt,used:(await ctx.db.query("outreachLiteUsage").withIndex("by_month",q=>q.eq("month",new Date().toISOString().slice(0,7))).first())?.reserved??0,scope:m.size,externalRefs:refs.filter(id=>!m.has(id)).length,blocked:p.blocked,round:p.round,remainingDeferred:p.deferred.length,cursor:p.cursor,ids:p.ids.length,started:p._creationTime,now:Date.now(),debits:ledger.filter(t=>t.amountCents<0).length,dnc:dnc.length};
`);
output("audit",audit);
check(audit.scope===180 && !audit.externalRefs && audit.started===1797839321966.2024 && !p.verifiers.includes("ZeroBounce"),"Wrong scope");

// Once only and only against the audited waiting generation. No retries,
// no general pass controls, no exports of keys or owner contact information.
check(process.env.GITHUB_RUN_ATTEMPT==="1" && p.generation===1659 && p.state==="waiting" &&
 p.wake===1797982622949 && !p.batchOpen && p.savedChecks.total===460 &&
 p.savedChecks.remaining===0 && p.rechecks.remaining===30 && audit.ids===97 && !audit.debits && !audit.dnc &&
 baseline.manager===165 && baseline.eligible===177 && baseline.names===84 && baseline.identities===84 &&
 baseline.managerGap===89 && p.stats?.officerNames===84 && p.stats.officerRows===89 && !p.stats.oceanTotal &&
 !p.stats.oceanSearches && audit.now<p.wake-3600000,"Review changed investor scope");
const field="OUTREACH_LEADOCEAN_LIST_ID";
function listSetting(args){
  const result=spawnSync('../../node_modules/.bin/convex',['env',...args],
    {encoding:'utf8',timeout:30000,env:{...process.env,CONVEX_DEPLOY_KEY:key,NO_COLOR:"1"}});
  check(result.status===0,"Could not check the non-secret list setting");
  return result;
}
const existing=listSetting(["get",field]);
if(existing.stdout.trim()===l.id)output("scope",{alreadyConfigured:true});
else {
  check(!existing.stdout.trim()&&existing.stderr.includes(field)&&existing.stderr.includes("not found"),"Refusing to change an existing selection");
  listSetting(["set",field,l.id]);
  check(listSetting(["get",field]).stdout.trim()===l.id,"List restriction not confirmed");
  output("scope",{limitedToMidlandInvestors:true});
}
const ready=progress();
check(ready.leadOcean?.configured && ready.leadOcean.available && ready.generation===p.generation && ready.passId===p.passId,"Missing key or scope changed");
const acct=run("freePass:checkLeadOcean",target,userId);
output("account",acct);
check(acct.ok===true && Number.isInteger(acct.remaining) && acct.remaining>=89*6 && acct.remaining<=1000,"Free plan or allowance not confirmed");
run("freePass:runLeadOcean",{...target,passId:p.passId,generation:p.generation},userId);
output("queued",{investors:180,gapRows:89,decisionMakers:84});
await new Promise(r=>setTimeout(r,3500));
progress();
