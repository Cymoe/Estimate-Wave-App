import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('MIDLAND',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','ageChecks:status'].includes(name),'Unsupported operation');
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
 const groups=await Promise.all(ids.map(id=>ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',id)).collect()));
 if(groups.some((g,i)=>g.some(m=>m.organizationId!==organizationId)||g.length!==lists[i].rowCount))return null;
 const sets=groups.map(g=>new Set(g.map(m=>m.contactId)));
 const contacts=[...new Set(sets.flatMap(g=>[...g]))];
`;
import ts from "typescript";
import { readFileSync } from "node:fs";
const lib=file=>readFileSync("convex/lib/"+file+".ts","utf8");
const snippet=(code,start,end)=>{ const i=code.indexOf(start),j=code.indexOf(end,i);check(i>=0&&j>i,"Source changed");return code.slice(i,j); };
const trace=lib("skipTrace");
const tests=[
  snippet(trace,"export const isCompanyName =","/** Who runs"),
  snippet(lib("ownerSearch"),"export function individual(","type Owner ="),
  snippet(lib("outreach"),"const squash =","/** Land lists exclude"),
  lib("ownerAge")
].join("\n").replaceAll("export ","");
const logic=ts.transpileModule(tests,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;
const snapshot=()=>read(base+logic+`
 const job=await ctx.db.query("outreachAgeChecks").withIndex("by_org",q=>q.eq("organizationId",organizationId)).order("desc").first();
 const keys=new Set(), eligible=[],stats={individual:0,excluded:0,ambiguous:0},byList={};
 for(let i=0;i<contacts.length;i+=48){
   const batch=await Promise.all(contacts.slice(i,i+48).map(id=>ctx.db.get(id)));
   for(const c of batch){
     if(!c || c.organizationId!==organizationId || !c.key || !sets.every((s,j)=>s.has(c._id)===c.listIds.includes(ids[j])))return null;
     keys.add(c.key);
     if(c.company!==undefined||!c.kinds.includes("land")||c.kinds.includes("realtor"))continue;
     stats.individual++;
     const blocked=c.leadId || c.clientId || c.afterLookup || ["skip","not_interested","lead","client","done"].includes(c.status) ||
       c.email?.state==='opted_out' || c.note?.startsWith('Sample') || c.unlock?.simulated ||
       Object.values(c.enrichment??{}).some(v=>v?.simulated||v?.status==='running');
     if(blocked){stats.excluded++;continue}
     if(!individual(c)){stats.ambiguous++;continue}
     eligible.push(c._id);
     const ident=JSON.stringify([c.key,c.name,c.company,c.mailing.address,c.mailing.city,c.mailing.state,c.mailing.zip]);
     const exact=c.ownerBirth?.identity===ident;
     const year=exact&&validBirthYear(c.ownerBirth.year)?c.ownerBirth.year:undefined;
     const h=c.ageHints?.identity===ident&&!(exact&&c.ownerBirth.year===null)?c.ageHints:undefined;
     const confirmed=isBoomer(year),likely=!exact&&likelyBoomer(h),senior=!!h?.seniorRoll;
     const labels=["unique"];
     if(sets[0].has(c._id))labels.push("large");
     if(sets[1].has(c._id))labels.push("small");
     if(labels.length===3)labels.push("overlap");
     for(const label of labels){
       const t=byList[label]??={owners:0,years:0,bands:0,confirmed:0,likely:0,senior:0,any:0,seniorAndBoomer:0};
       t.owners++;
       if(year)t.years++;
       if(!exact&&h?.band&&!h.conflict&&validBand(h.band))t.bands++;
       if(confirmed)t.confirmed++;
       if(likely)t.likely++;
       if(senior)t.senior++;
       if(confirmed||likely||senior)t.any++;
       if((confirmed||likely)&&senior)t.seniorAndBoomer++;
     }
   }
 }
 const ledger=job?await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",job._creationTime)).collect():[];
 const pool=new Set(eligible);
 return {organizationId,userId:user._id,eligible,stats,byList,prior:!!job,
   same:!!job&&job.ids.length===pool.size&&new Set(job.ids).size===pool.size&&job.ids.every(id=>pool.has(id)),
   debits:ledger.filter(w=>w.amountCents<0).length,keys:keys.size,sizes:sets.map(s=>s.size),ready:!!org.toolsUnlockedAt};
`);
const current=snapshot();
check(current,"List, user or membership changed");
const {organizationId,userId,eligible,...info}=current;
output("snapshot",info);
check(current.ready && current.keys===1964 && current.sizes[0]===970 && current.sizes[1]===1036 && current.stats.individual===1353 && eligible.length===1306,"Scope changed");
const state=run("ageChecks:status",{organizationId},userId);
output("config",{lead:state.lead,usa:state.usa,prior:!!state.report});
check(current.same && state.report,"No matching run");const started=state.report.id;
let report;
for(let i=0;i<28;i++){
  report=run("ageChecks:status",{organizationId},userId).report;
  check(report?.id===started && report.total===eligible.length,"Unexpected job");
  const {id,...progress}=report;
  output("progress",progress);
  if(report.state!=="running")break;
  await new Promise(r=>setTimeout(r,5000));
}
const result=snapshot();
check(result?.same,"Membership changed");
output("results",{byList:result.byList,debits:result.debits});
check(report.state==="done"&&report.cursor===eligible.length&&report.seniors===result.byList.unique.senior&&result.debits===0,"Review job");
const counts={};
for(let i=0;i<eligible.length;i+=200){
 const part=read(logic+`
 const p=await ctx.db.get(${json(started)});
 if(p.state!=="done"||p.organizationId!==${json(organizationId)})return null;
 const totals={checked:0,land:0,landWithId:0,home:0,homestead:0,seniorHome:0,linked:0,indicator:0};
 for(const id of p.ids.slice(${i},${i+200})){
   const c=await ctx.db.get(id);
   if(!c||c.organizationId!==p.organizationId)return null;
   const holdings=(await ctx.db.query("parcels").withIndex("by_county_and_owner_key",q=>q.eq("county","Midland").eq("ownerKey",c.key)).collect()).filter(x=>!x.retiredAt&&!x.companyOwned);
   const land=holdings.filter(x=>/^[CDEO][0-9]?$/.test(x.useCode)&&!x.buildings?.some(b=>["COMM","OFC","WHSE","RES","RES2","MH"].includes(b)));
   const homes=holdings.filter(x=>/^A[1-5]$/.test(x.useCode));
   const senior=homes.filter(x=>x.homestead&&x.over65);
   totals.checked++;
   if(land.length)totals.land++;
   if(land.some(x=>x.ownerId&&x.rollAt))totals.landWithId++;
   if(homes.length)totals.home++;
   if(homes.some(x=>x.homestead))totals.homestead++;
   if(senior.length)totals.seniorHome++;
   if(senior.some(x=>land.some(l=>l.rollAt&&l.ownerId&&l.rollAt===x.rollAt&&l.ownerId===x.ownerId)))totals.linked++;

   const linked=senior.some(x=>land.some(l=>l.rollAt&&l.ownerId&&l.rollAt===x.rollAt&&l.ownerId===x.ownerId));
   const add=k=>totals[k]=(totals[k]??0)+1;
   if(c.ageHints?.seniorRoll){totals.indicator++;if(!linked)add("unexpected");continue}
   if(!linked)continue;
   if(!c.mailing.address)add("noAddress");
   else if(ownerKey(c.name)!==c.key.split("|")[0])add("nameMismatch");
   else if(new Set(land.filter(l=>l.rollAt&&l.ownerId).map(l=>l.ownerId)).size>1)add("multipleOwnerIds");
   else if(new Set(land.filter(l=>l.rollAt&&l.ownerId).map(l=>l.rollAt)).size>1)add("differentRoll");
   else if(land.some(l=>/^(0+|null|unknown|n[/]a)$/i.test(l.ownerId?.trim())))add("badId");
   else add("otherKeyMismatch");

 }
 return totals;`);
 check(part,"Scope changed");
 for(const [k,v] of Object.entries(part))counts[k]=(counts[k]??0)+v;
}
output("cad",counts);
