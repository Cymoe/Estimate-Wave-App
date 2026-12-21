import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('OUTREACH',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','ageChecks:status','ageChecks:start'].includes(name),'Unsupported operation');
  const options=user?['--identity',json({subject:user})]:[];
  const r=spawnSync('../../node_modules/.bin/convex',['run',...options,name,typeof args==='string'?args:json(args)],
    {encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0) {
    const diagnosis=(r.stderr??'').match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|[0-9]+ (?:MiB|bytes)|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments|already active/ig);
    output('diagnosis',{name,exit:r.status,diagnosis,code:r.error?.code}); throw Error('Convex request failed');
  }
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
  snippet(lib("ownerSearch"),"export function individual(","type Owner ="),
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
const scope=()=>read(base+`
 const saved=(await ctx.db.query('outreachLists').withIndex('by_organization',q=>q.eq('organizationId',organizationId)).collect()).filter(l=>!l.removing);
 if (!org.toolsUnlockedAt || saved.some(l=>l.filling))return null;
 return {organizationId,userId:user._id,lists:saved.map(l=>({id:l._id,archived:!!l.archivedAt,kind:l.definition.who,n:l.rowCount}))};
`);
const initial=scope();
check(initial,"Incomplete lists or account mismatch");
const {organizationId,userId,lists}=initial;
const status=()=>run("ageChecks:status",{organizationId},userId);
const config=status();
const prior=config.report;
const summary=r=>r&&Object.fromEntries(Object.entries(r).filter(([k])=>k!=="id"));
output("scope",{lists:lists.length,archived:lists.filter(l=>l.archived).length,rows:lists.reduce((n,l)=>n+l.n,0),lead:config.lead,usa:config.usa,report:summary(prior)});
function snapshot(){
 const rows=[],sizes=lists.map(()=>0);
 let cursor=-1;
 while(true){
   const result=read(rules+`
     const organizationId=${json(organizationId)}, listIds=${json(lists.map(l=>l.id))};
     const known=await knownOf(ctx,organizationId);
     const rows=await ctx.db.query("outreachContacts").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gt("_creationTime",${cursor})).take(1200);
     const items=[];
     for(const c of rows){
       const membership=c.listIds.map(id=>listIds.indexOf(id)).filter(i=>i>=0);
       if(!membership.length)continue;
       const person=individual(c),identity=freeIdentity(c);
       const exact=c.ownerBirth?.identity===identity;
       const removed=exact&&c.ownerBirth.year===null;
       const year=person&&exact&&validBirthYear(c.ownerBirth.year)?c.ownerBirth.year:undefined;
       const hints=person&&!removed&&c.ageHints?.identity===identity?c.ageHints:undefined;
       const band=!!(!exact&&hints?.band&&!hints.conflict&&validBand(hints.band));
       const ok=person&&!removed&&eligible(c,{organizationId})&&!knownFor(c,known);
       items.push([c._id,membership,person,ok,!!year,band,isBoomer(year),!!(band&&likelyBoomer(hints)),!!hints?.seniorRoll]);
     }
     return {items, next:rows.length===1200?rows[rows.length-1]._creationTime:null};
   `);
   for(const [id,groups,person,ok,year,band,confirmed,likely,senior] of result.items){
     groups.forEach(i=>sizes[i]++);
     rows.push({id,groups,person,ok,year,band,confirmed,likely,senior});
   }
   if(result.next===null)break;
   check(result.next>cursor,"Page error");
   cursor=result.next;
 }
 check(new Set(rows.map(c=>c.id)).size===rows.length,"Contact read twice");
 const eligible=rows.filter(c=>c.ok);
 const tally=(arr)=>Object.fromEntries(["person","ok","year","band","confirmed","likely","senior","both","any"].map(k=>[k,arr.filter(c=>k==="both"?c.senior&&(c.confirmed||c.likely):k==="any"?c.senior||c.confirmed||c.likely:c[k]).length]));
 const original=c=>c.groups.some(i=>ids.includes(lists[i].id));
 const kinds=[...new Set(lists.map(l=>l.kind))];
 output("totals",{unique:rows.length,shared:rows.filter(c=>c.groups.length>1).length,sharedEligible:eligible.filter(c=>c.groups.length>1).length,all:tally(rows),eligible:tally(eligible),original:tally(eligible.filter(original)),other:tally(eligible.filter(c=>!original(c))),differences:sizes.filter((n,i)=>n!==lists[i].n).length});
 output("categories",kinds.map(k=>{const sub=rows.filter(c=>c.groups.some(i=>lists[i].kind===k)),t=tally(sub);return [k,lists.filter(l=>l.kind===k).length,sub.length,t.ok,t.confirmed,t.likely,t.senior]}));
 check(sizes.every((n,i)=>n===lists[i].n),"List sizes differ");
 return eligible.map(c=>c.id);
}
const contacts=snapshot();
check(process.env.GITHUB_RUN_ATTEMPT==="1"&&prior?.state==="done"&&prior.updated===1797837095219&&lists.length===13&&contacts.length===3517,"Scope changed or already processed");
const since=read('return Date.now();');
const audit=()=>read(base+`
 const job=await ctx.db.query("outreachAgeChecks").withIndex("by_org",q=>q.eq("organizationId",organizationId)).order("desc").first();
 const ledger=await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",${since})).collect();
 return {ids:job.ids,key:job._id,debits:ledger.filter(w=>w.amountCents<0).length};
`);
const checkJob=(id,selected)=>{
 const a=audit();
 check(a.key===id&&json(a.ids)===json(selected),"Job membership changed");
 output("audit",{matched:a.ids.length,debits:a.debits});
 check(!a.debits,"Unexpected debits");
};

let complete=0, seniors=0;
for(let i=0;i<contacts.length;i+=3517){
 const selected=contacts.slice(i,i+3517);
 const id=run("ageChecks:start",{organizationId,contactIds:selected,useTrial:false},userId);
 let report;
 for(let n=0;n<65;n++){
   report=status().report;
   check(report?.id===id && report.total===selected.length,"Unexpected job");
   if(report.state!=="running"||n%4===0)output("progress",summary(report));
   if(report.state!=="running")break;
   await new Promise(resolve=>setTimeout(resolve,5000));
 }
 check(report.state==="done"&&report.cursor===selected.length,"Review job");
 checkJob(id,selected);
 complete+=report.checked;
 seniors+=report.seniors;
 output("processed",{complete,seniors});
}
check(json(scope())===json(initial),"Lists changed");
check(json(snapshot())===json(contacts),"Contacts changed");
check(complete===contacts.length,"Review skipped contacts");
