import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('OUTREACH',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','freePass:status'].includes(name),'Unsupported operation');
  const options=user?['--identity',json({subject:user})]:[];
  const r=spawnSync('../../node_modules/.bin/convex',['run',...options,name,typeof args==='string'?args:json(args)],
    {encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0) {
    const diagnosis=(r.stderr??'').match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|[0-9]+ (?:MiB|bytes)|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments|already active/ig);
    output('diagnosis',{name,exit:r.status,diagnosis,code:r.error?.code}); throw Error('Convex request failed');
  }
  if(name==="freePass:status" && !r.stdout.trim())return null;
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
for(const [automatic,total] of [[false,1963],[true,1352]]){
 const p=run("freePass:status",{organizationId,automatic},userId);
 output("land",{automatic,total:p?.total,state:p?.state,completed:p?.completed,starter:p?.starter});
 check(p?.state==="stopped"&&p.total===total&&!p.batchOpen,"Land not paused");
}
function coverage(){
 const summary=read(base+helpers+rules+`
 const listId=${json(l.id)};
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
 const known=await knownOf(ctx,organizationId);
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
  const data={total:true,readyPhone,goodEmail,bothReady:readyPhone&&goodEmail,managerGap:allowed&&c.person?.name&&(oe||op),eligibleComplete:allowed&&c.person&&!(oe||op),under5:c.properties<5,shared:c.listIds.length>1,senior:c.ageHints?.identity===identity&&c.ageHints?.seniorRoll,birth:age,band:c.ageHints?.identity===identity&&c.ageHints?.band,manager:c.person?.name,hasEmail:c.emails?.length,invalid:c.emails?.some(e=>e.verified===false),unsure:c.emails?.some(e=>e.checked==="unknown"),email,verified,hasPhone:c.phones?.length,callOk:phone,both:email&&phone,neither:!email&&!phone,verifiedBoth:verified&&phone,simulated:isSampleRun(c)||Object.values(cells).some(x=>x?.simulated)||email&&isSampleAddress(email),pending:cached?.pending,hidden:cached?.phone,eligible:allowed,needEmail:allowed&&oe,needPhone:allowed&&op,canSearch:allowed&&person&&searchIdentity(c),freeGap:allowed&&((company&&(!c.person||op||oe))||(person&&searchIdentity(c)&&(op||oe))),newSearch:allowed&&person&&searchIdentity(c)&&!cached?.pending&&c.freeSearch?.identity!==identity,invalidOnly:!email&&c.emails?.length,mail:c.mailing.address&&c.mailing.city&&c.mailing.state&&c.mailing.zip};
  for(const group of ["all",company?"business":person?"person":"uncertain"]){
   const t=stats[group]??={};
   for(const [k,v] of Object.entries(data))t[k]=(t[k]??0)+(v?1:0);
  }
 }
 return {contactIds,stats,distinctAddresses:emails.size,verifiedPrimary:verifiedEmails.size};
 `);
 check(summary&&summary.contactIds.length===l.rows,"Membership changed");
 const {contactIds,...totals}=summary;

 check(new Set(contactIds).size===180 && totals.stats.business?.total===180 && !totals.stats.all.under5 && !totals.stats.all.simulated, "Scope mismatch");
 output("coverage",{...totals.stats.all,distinctAddresses:totals.distinctAddresses,verifiedPrimary:totals.verifiedPrimary});
 return totals.stats.all;
}
function progress(){
 const p=status();
 check(p?.total===180&&p.savedChecks&&p.treg&&!p.automatic&&!p.screened&&!p.submitted&&!p.totalCents,"Unexpected pass");
 output("investors",{...p,passId:undefined});
 return p;
}
const p=progress();
check(p.cycle===1797894613534,"Unexpected discovery cycle");
coverage();
const audit=read(base+`
 const p=await ctx.db.get(${json(p.passId)});
 if(!p||p.organizationId!==organizationId||p.companyListId!==${json(l.id)})return null;
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",p.companyListId)).collect();
 const m=new Set(members.map(r=>r.contactId));
 const refs=[...p.ids,...p.deferred,...p.screen,...p.missing,...p.emailOnly,...p.savedChecks.queue.flatMap(r=>r.contacts)];
 const ledger=await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 const dnc=await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 const exa=await ctx.db.query("sourcePace").withIndex("by_source",q=>q.eq("source","exa-keyless")).first();
 return {cycle:p.cycle,keylessNext:exa?.nextAt,used:${json(used)},scope:m.size,externalRefs:refs.filter(id=>!m.has(id)).length,blocked:p.blocked,round:p.round,remainingDeferred:p.deferred.length,cursor:p.cursor,ids:p.ids.length,started:p._creationTime,now:Date.now(),debits:ledger.filter(t=>t.amountCents<0).length,dnc:dnc.length};
`);
output("audit",audit);
check(audit.scope===180 && !audit.externalRefs && audit.started===1797839321966.2024 && !p.verifiers.includes("ZeroBounce"),"Wrong scope");

// Diagnostic queries only. Return counters, never a person, address, phone, email or parcel.
const more=ts.transpileModule([
 snippet(lib("parcels"),"const WORDS:","const DIRECTIONS"),
 snippet(lib("outreach"),"export const companyKey =","/** A company's part"),
 snippet(trace,"const SAME_WORD:","/** Words that only say"),
 snippet(lib("freeDiscovery"),"export function location(","// Only a named officer")
].join("\n").replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
async function analyze(ctx,organizationId,listId,passId,mode,offset) {
 const p=await ctx.db.get(passId);
 if(!p||p.organizationId!==organizationId||p.companyListId!==listId||p.total!==180)return null;
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
 if(members.length!==180)return null;
 const known=await knownOf(ctx,organizationId), data={},rows=[];
 const inc=(k,n=1)=>data[k]=(data[k]||0)+n;
 const normName=x=>String(x||"").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
 const key=x=>{const {first,last}=splitName(x||"","person");return first&&last?normName(first+" "+last):"";};
 const okPhone=x=>!x.dnc&&!x.litigator&&x.grade!=="F"&&validPhone(x.number);
 const okEmail=x=>x.verified===true&&x.nameMatch!==false&&x.grade!=="F"&&validEmail(x.email)&&!isSampleAddress(x.email);
 const names=new Set(), gaps=new Set(),gapNames=new Set(),allVerified=new Set(),allGoodPhones=new Set();
 for(const m of members){
  const c=await ctx.db.get(m.contactId);
  if(!c||c.organizationId!==organizationId||!c.listIds.includes(listId))return null;
  const name=(c.person?.name||"").trim().replace(/^([^,]+),\s*(.+)$/, "$2 $1").replace(/\s+/g," ");
  const mail=(c.emails||[]).filter(okEmail),phone=(c.phones||[]).filter(okPhone);
  const eligibleHere=eligible(c,{organizationId})&&!knownFor(c,known), needP=!phone.length,needE=!mail.length;
  if(name)names.add(normName(name));
  for(const x of mail)allVerified.add(validEmail(x.email));
  for(const x of phone)allGoodPhones.add(validPhone(x.number));
  const row={c,name,mail,phone,needP,needE,eligibleHere,gap:eligibleHere&&(needP||needE||!name)};
  rows.push(row);
 }
 if(mode==="profile"){
  inc("distinctNames",names.size);inc("distinctVerifiedAddresses",allVerified.size);inc("distinctUnflaggedNumbers",allGoodPhones.size);
  const agents=await ctx.db.query("realtors").withIndex("by_county_and_type",q=>q.eq("county","Midland")).take(3500);
  const agentKeys=new Set(agents.filter(a=>a.first&&a.last&&a.type!=="brokerage").map(a=>normName(a.first+" "+a.last)));
  inc("trecRead",agents.length);
  for(const {c,name,needP,needE,gap,eligibleHere} of rows){
   const cat=["roll","permits","tx-comptroller","treg","exa","sosdata","opensosdata","tracerfy","batchdata"].includes(c.person?.source)?c.person.source:"other";
   if(name)inc("named_"+cat);
   if(!gap)continue;
   inc("gaps");inc(name?"namedGap":"unnamedGap");
   if(needP)inc("needPhone");if(needE)inc("needEmail");if(needP&&needE)inc("needBoth");
   if(name&&needP)inc("namedNeedP");if(name&&needE)inc("namedNeedE");
   if(name&&needP&&needE)inc("namedNeedBoth");
   if(p.ids.includes(c._id))inc("retry");
   if(location(c))inc("locationEligible");
   if(c.mailing.city?.trim().toUpperCase()==="MIDLAND"&&c.mailing.state==="TX")inc("midlandMail");
   if(c.mailing.state&&c.mailing.state!=="TX")inc("otherState");
   if(c.brand)inc("alias");
   if(c.person?.address)inc("namedAddress");
   if(c.person?.confirmedBy?.length)inc("corroborated");
   if(c.person?.via)inc("sisterSource");
   if(name){
    inc("gap_"+cat);gaps.add(normName(name));gapNames.add(key(name));
    if(location(c)&&name.length<=100&&!isCompanyName(name)&&!/\b(?:unknown|redacted|trustee|deceased|estate|heirs)\b/i.test(name)&&/^\p{L}[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,4}$/u.test(name))inc("nameAndPlaceEligible");
    if(key(name)&&agentKeys.has(key(name)))inc("trecNameOnly");
    const peers=rows.filter(r=>r.c._id!==c._id&&r.eligibleHere&&r.name&&normName(r.name)===normName(name));
    if(peers.length)inc("sameNameOnList");
    if(peers.some(r=>needP&&r.phone.length||needE&&r.mail.length))inc("sameNamePossible");
    if(peers.some(r=>(needP&&r.phone.length||needE&&r.mail.length)&&(c.home&&r.c.home===c.home||c.mail&&r.c.mail===c.mail)))inc("sameAddressPossible");
   }
   if(needE){
    if(!c.emails?.length)inc("noSaved");
    else if(c.emails.some(e=>e.checked==="unknown"))inc("inconclusive");
    else inc("otherSaved");
   }
   if(needP&&c.phones?.length)inc("flaggedOnly");
   const hosts=(c.emails||[]).map(e=>e.email.split("@")[1]?.toLowerCase()).filter(Boolean);
   if(hosts.some(h=>matchesBrand(h,c.company)))inc("exactSavedHost");
   if(hosts.some(h=>!(/^(gmail|yahoo|outlook|hotmail|icloud|aol|msn|sbcglobal|att|live|me|mac|ymail|protonmail|grandecom|suddenlink|earthlink|windstream|mail|verizon)\./.test(h))))inc("nonCommonHost");
   const held=await ctx.db.query("outreachFreeCandidates").withIndex("by_contact",q=>q.eq("contactId",c._id)).first();
   if(held?.organizationId===organizationId&&held.identity===freeIdentity(c)){
    for(const [type,value] of [["phone",held.phone],["email",held.pending]])if(value)inc(type+"Source_"+(["exa","permits","treg","quickenrich","treg-company"].includes(value.source)?value.source:"other"));
    if(held.phone&&held.pending)inc("sameHeld");
    if(held.phone&&allGoodPhones.has(validPhone(held.phone.number)))inc("alreadyHeldNumber");
    if(held.pending&&allVerified.has(validEmail(held.pending.email)))inc("alreadyHeldEmail");
   }
  }
  inc("distinctGapNames",gaps.size);inc("firstLastGapKeys",gapNames.size);
 }else{
  const slice=rows.filter(r=>r.gap).slice(offset,offset+12);
  for(const {c,name,needP,needE} of slice){
   inc("rows");
   const related=new Map();
   if(c.home)for(const r of await ctx.db.query("outreachContacts").withIndex("by_organization_and_home",q=>q.eq("organizationId",organizationId).eq("home",c.home)).take(30))related.set(r._id,r);
   if(c.mail)for(const r of await ctx.db.query("outreachContacts").withIndex("by_organization_and_mail",q=>q.eq("organizationId",organizationId).eq("mail",c.mail)).take(30))related.set(r._id,r);
   const peers=[...related.values()].filter(r=>name&&r._id!==c._id&&r.person?.name&&normName(r.person.name)===normName(c.person.name)&&eligible(r,{organizationId})&&!knownFor(r,known));
   if(peers.length)inc("sharedPersonAddress");
   if(needP&&peers.some(r=>r.phones?.some(okPhone)))inc("crossPhone");
   if(needE&&peers.some(r=>r.emails?.some(okEmail)))inc("crossEmail");
   const parcels=await ctx.db.query("parcels").withIndex("by_county_and_owner_key",q=>q.eq("county","Midland").eq("ownerKey",c.key)).take(81);
   if(parcels.length>80)inc("parcelCap");
   const primary=addressKey(c.property?.address);
   const keys=new Set(parcels.slice(0,80).filter(x=>!x.retiredAt&&x.addressKey).map(x=>x.addressKey));
   inc("additional",keys.size-(keys.has(primary)?1:0));
   if(primary)keys.add(primary);
   const flags=new Set();
   for(const k of keys){
    const permits=await ctx.db.query("permits").withIndex("by_county_and_address_key",q=>q.eq("county","Midland").eq("addressKey",k)).take(50);
    const bucket=k===primary?"primary":"other";
    if(permits.length===50)inc("permitCap");
    if(permits.length)flags.add(bucket+"Permits");
    for(const permit of permits)for(const a of permit.contacts||[]){
     flags.add(bucket+"Contacts");
     const match=companyKey(a.company)&&companyKey(c.company)===companyKey(a.company);
     const person=name&&key(name)&&a.person&&key(name)===key(a.person);
     if(!match&&!person)continue;
     if(match)flags.add(bucket+"Company");
     if(person)flags.add(bucket+"Person");
     if(needP&&a.phone&&validPhone(a.phone)&&!c.phones?.some(x=>validPhone(x.number)===validPhone(a.phone)))flags.add(bucket+"NewP");
     if(needE&&a.email&&validEmail(a.email)&&!c.emails?.some(x=>validEmail(x.email)===validEmail(a.email)))flags.add(bucket+"NewE");
    }
   }
   for(const f of flags)inc(f);
  }
 }
 return data;
}
function analyzePart(mode,offset=0){
 const source=base+helpers+rules+more+'\nreturn ('+analyze.toString()+')(ctx,organizationId,'+json(l.id)+','+json(p.passId)+','+json(mode)+','+offset+');';
 check(source.length<125000,"Report too large");
 const data=read(source);
 check(data&&Object.values(data).every(Number.isInteger),"Aggregate only");
 return data;
}
if(process.env.DETAILED_READ_ONLY==="true"){
const profile=analyzePart("profile");
output("profile",profile);
const cross={};
for(let i=0;i<profile.gaps;i+=12){
 const part=analyzePart("cross",i);
 for(const [k,n] of Object.entries(part))cross[k]=(cross[k]||0)+n;
}
output("cross",cross);
}
