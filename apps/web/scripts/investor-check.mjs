import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('OUTREACH',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','freePass:status','freePass:checkBalances'].includes(name),'Unsupported operation');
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
const helpers=ts.transpileModule([snippet(trace,"export function splitName(","const digits ="),snippet(trace,"export const STATE_NAMES:","const ENTITY ="),snippet(lib("emailOutreach"),"export const isSampleAddress","export type NotEmailed")].join("\n").replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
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
 output("land",{automatic,total:p?.total,state:p?.state,completed:p?.completed});
 check(p?.state==="stopped"&&p.total===total&&!p.batchOpen,"Land not paused");
}
function coverage(){
 const summary=read(base+helpers+rules+`
 const listId=${json(l.id)};
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",listId)).collect();
 const known=await knownOf(ctx,organizationId);
 const stats={},contactIds=[],emails=new Set();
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
  const op=!c.phones?.length&&cells.phone.status!=="found"&&!cached?.phone;
  const oe=!email;
  const age=c.ownerBirth?.identity===identity&&c.ownerBirth.year;
  if(email)emails.add(email);
  const data={total:true,under5:c.properties<5,shared:c.listIds.length>1,senior:c.ageHints?.identity===identity&&c.ageHints?.seniorRoll,birth:age,band:c.ageHints?.identity===identity&&c.ageHints?.band,manager:c.person?.name,hasEmail:c.emails?.length,invalid:c.emails?.some(e=>e.verified===false),unsure:c.emails?.some(e=>e.checked==="unknown"),email,verified,hasPhone:c.phones?.length,callOk:phone,both:email&&phone,neither:!email&&!phone,verifiedBoth:verified&&phone,simulated:isSampleRun(c)||Object.values(cells).some(x=>x?.simulated)||email&&isSampleAddress(email),pending:cached?.pending,hidden:cached?.phone,eligible:allowed,needEmail:allowed&&oe,needPhone:allowed&&op,canSearch:allowed&&person&&searchIdentity(c),freeGap:allowed&&((company&&(!c.person||op||oe))||(person&&searchIdentity(c)&&(op||oe))),newSearch:allowed&&person&&searchIdentity(c)&&!cached?.pending&&c.freeSearch?.identity!==identity,invalidOnly:!email&&c.emails?.length,mail:c.mailing.address&&c.mailing.city&&c.mailing.state&&c.mailing.zip};
  for(const group of ["all",company?"business":person?"person":"uncertain"]){
   const t=stats[group]??={};
   for(const [k,v] of Object.entries(data))t[k]=(t[k]??0)+(v?1:0);
  }
 }
 return {contactIds,stats,distinctAddresses:emails.size};
 `);
 check(summary&&summary.contactIds.length===l.rows,"Membership changed");
 const {contactIds,...totals}=summary;

 check(new Set(contactIds).size===180 && totals.stats.business?.total===180 && !totals.stats.all.under5 && !totals.stats.all.simulated, "Scope mismatch");
 output("coverage",{...totals.stats.all,distinctAddresses:totals.distinctAddresses});
 return contactIds;
}
function progress(){
 const p=status();
 check(p?.total===180&&p.savedChecks&&p.treg&&!p.automatic&&!p.screened&&!p.submitted&&!p.totalCents,"Unexpected pass");
 output("investors",{...p,passId:undefined});
 return p;
}
let p=progress();
for(let i=0; i<1 && p.state==="running";i++){
 await new Promise(resolve=>setTimeout(resolve,13000));
 p=progress();
}
coverage();
const audit=read(base+`
 const p=await ctx.db.get(${json(p.passId)});
 if(!p||p.organizationId!==organizationId||p.companyListId!==${json(l.id)})return null;
 const members=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",p.companyListId)).collect();
 const m=new Set(members.map(r=>r.contactId));
 const refs=[...p.ids,...p.deferred,...p.screen,...p.missing,...p.emailOnly,...p.savedChecks.queue.flatMap(r=>r.contacts)];
 const ledger=await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 const dnc=await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",p._creationTime)).collect();
 return {scope:m.size,externalRefs:refs.filter(id=>!m.has(id)).length,blocked:p.blocked,round:p.round,cursor:p.cursor,ids:p.ids.length,started:p._creationTime,now:Date.now(),debits:ledger.filter(t=>t.amountCents<0).length,dnc:dnc.length};
`);
output("audit",audit);
check(audit.scope===180 && !audit.externalRefs && audit.started===1797839321966.2024 && !p.verifiers.includes("ZeroBounce"),"Wrong scope");
async function creditsOnly(){
  const response=spawnSync('../../node_modules/.bin/convex',['env','get','ZEROBOUNCE_FREE_API_KEY'],{encoding:"utf8",timeout:30000,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  check(response.status===0 && response.stdout.trim() && !/\s/.test(response.stdout.trim()),"No verification key");
  try {
    const url=new URL('https://api.zerobounce.net/v2/getcredits');
    url.searchParams.set('api_key',response.stdout.trim());
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
    const data=await r.json();
    const count=String(data?.Credits??data?.credits);
    if(r.status===200 && /^\d+$/.test(count))return {balance:Number(count),autoPayFlag:typeof data.auto_pay==="boolean"?data.auto_pay:null,onlyBalance:Object.keys(data).length===1};
  }catch{}
  throw Error('Balance unavailable');
}
output('zeroBalance',await creditsOnly());
// Only include this in the private investor maintenance workflow after explicit authorization for prepaid usage.
import {appendFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
const startingCredits=await creditsOnly();
check(process.env.GITHUB_RUN_ATTEMPT==="1" && p.state==="waiting" && p.generation===1062 &&
      p.savedChecks.remaining===241 && p.savedChecks.total===460 && !p.batchOpen &&
      !audit.debits && !audit.dnc && startingCredits.balance===31131,"Scope or balance changed");
const patch=readFileSync("scripts/investor-once.txt","utf8");
function digest(s){return createHash("sha256").update(s).digest("hex");}
const path="convex/freePass.ts";
const original=readFileSync(path,"utf8");
check(digest(original)==="a6002ac2eb59d30567f457a497a44c480b20f60c71c19896d35810467ba146fa" && digest(patch)==="73245b22d5b219bac95c492713a90a8c9c9205ef6ee46114f60c3b0378929e8f","Code changed");
const cli=(args,timeout)=>{
 const r=spawnSync('../../node_modules/.bin/convex',args,{encoding:"utf8",timeout,maxBuffer:6000000,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
 if(r.status!==0) output("failure",{cmd:args[0],status:r.status,code:r.error?.code,reason:r.stderr?.match(/Deployment mismatch|Unexpected investor pass|Land must stay stopped|Invalid queue|Unexpected account|Starting balance changed|Eligibility changed|List no longer matches|Unexpected balance movement|Exceeds authorized balance|Batch already reserved or changed|Stale batch|Balance unavailable|timed out|Unauthorized|Server Error|Cannot find|Uncaught Error|Conflict|Rate limit|invalid arguments|Too many|Cannot resolve/gi)});
 check(r.status===0,"Maintenance command failed: "+args[0]);
 return r.stdout;
};
const deploy=()=>cli(["deploy","--yes","--typecheck","disable"],210000);
try{
 appendFileSync(path,patch);
 deploy();
 output("internalReady",true);
 const result=JSON.parse(cli(["run","freePass:verifyInvestorQueueOnce",json({passId:p.passId})],620000));
 const {before,after,submitted,errors}=result;
 output("prepaid",{before,after,submitted,errors});
}finally{
 writeFileSync(path,original);
 deploy();
 output("restored",true);
}
progress();
coverage();
for (const automatic of [false,true]) {
 const land=run("freePass:status",{organizationId,automatic},userId);
 output("landAfter",{total:land.total,state:land.state});
 check(land.state==="stopped","Land state changed");
}
output("balanceAfter",await creditsOnly());
