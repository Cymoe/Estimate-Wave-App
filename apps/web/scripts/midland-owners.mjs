import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('MIDLAND',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
const title='Midland · 5–50 and 0.90–1.10 acres · Individual owners';
function run(name,args,user){
  check(['--inline-query','outreach:readiness','freePass:status','freePass:start'].includes(name),'Unsupported operation');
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
 const pass=await ctx.db.query('outreachFreePasses').withIndex('by_org',q=>q.eq('organizationId',organizationId)).filter(q=>q.eq(q.field('automatic'),true)).order('desc').first();
 const groups=await Promise.all(ids.map(id=>ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',id)).collect()));
 if(groups.some((g,i)=>g.some(m=>m.organizationId!==organizationId)||g.length!==lists[i].rowCount))return null;
 const sets=groups.map(g=>new Set(g.map(m=>m.contactId)));
 const contacts=[...new Set(sets.flatMap(g=>[...g]))];
`;
const flags=run('outreach:readiness',{});
output('config',{starter:flags.starterSearch,exa:flags.freeDiscovery.exa,treg:flags.freeDiscovery.treg,simulated:flags.simulatedLookups,screening:flags.bulkDnc.screening});
const starterCheck=read(`
 const yes=process.env.OUTREACH_EXA_STARTER_ONLY;
 const configured=process.env.OUTREACH_EXA_STARTER_KEY;
 return {hasFlag:!!yes,flagTrue:yes==="true",canNormalize:yes?.trim().toLowerCase()==="true",hasKey:!!configured?.trim(),hasAlternateKey:!!process.env.EXA_STARTER_KEY,hasAlternateFlag:!!process.env.EXA_STARTER_ONLY,hasGenericKey:!!process.env.EXA_API_KEY,hasKnownVariable:!!process.env.CONVEX_CLOUD_URL};
`);
output("starterCheck",starterCheck);
const snapshot=()=>read(base+`
 const month=new Date().toISOString().slice(0,7);
 const used=(await ctx.db.query("outreachLiteUsage").withIndex("by_month",q=>q.eq("month",month)).first())?.reserved??0;
 const keys=new Set(),eligible=[],stats={},byList={};
 const inc=(name)=>stats[name]=(stats[name]??0)+1;
 const candidates=await ctx.db.query("outreachFreeCandidates").filter(q=>q.eq(q.field("organizationId"),organizationId)).collect();
 const privateRows=new Map(candidates.map(r=>[r.contactId,r]));
 for(let i=0;i<contacts.length;i+=48){
   const batch=await Promise.all(contacts.slice(i,i+48).map(id=>ctx.db.get(id)));
   for(const c of batch){
     if(!c || c.organizationId!==organizationId || !c.key || !sets.every((s,j)=>s.has(c._id)===c.listIds.includes(ids[j])))return null;
     keys.add(c.key);
     const blocked=c.leadId || c.clientId || c.afterLookup || ["skip","not_interested","lead","client","done"].includes(c.status) ||
       c.email?.state==='opted_out' || c.note?.startsWith('Sample') || c.unlock?.simulated ||
       Object.values(c.enrichment??{}).some(v=>v?.simulated||v?.status==='running');
     if(c.company!==undefined||!c.kinds.includes("land")||c.kinds.includes("realtor")){inc('other');continue}
     inc("individual");
     if(blocked){inc("excluded");inc(c.email?.state==='opted_out'?"optOut":c.leadId||c.clientId?"crm":c.afterLookup?"afterLookup":["skip","not_interested","lead","client","done"].includes(c.status)?c.status:"sampleOrBusy");continue}
     eligible.push(c._id);
     const fingerprint=JSON.stringify([c.key,c.name,c.company,c.mailing.address,c.mailing.city,c.mailing.state,c.mailing.zip]);
     const row=privateRows.get(c._id);
     const cached=row && row.identity===fingerprint && row._creationTime>Date.now()-90*86400000;
     const year=c.ownerBirth?.identity===fingerprint ? c.ownerBirth.year : null;
     const boomer=year>=1946&&year<=1964;
     const phone=!!c.phones?.length||!!(cached&&row.phone);
     const verified=c.emails?.some(e=>e.verified);
     if(c.phones?.length)inc("unlocked");
     if(cached&&row.phone)inc("privatePhone");
     if(cached&&row.pending)inc("pendingVerification");
     if(verified)inc("verified");
     if(c.emails?.length)inc("emails");
     if(phone&&verified)inc("both");
     if(phone||verified)inc("either");
     if(year)inc("birthYears");
     if(boomer)inc("boomers");
     const group=sets.every(s=>s.has(c._id))?"overlap":sets[0].has(c._id)?"largeOnly":"smallOnly";
     const tally=byList[group]??={owners:0,boomers:0,years:0};
     tally.owners++;
     if(year)tally.years++;
     if(boomer)tally.boomers++;
   }
 }
 const ledger=pass?await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",pass._creationTime)).collect():[];
 const debits=ledger.filter(w=>w.amountCents<0 && eligible.includes(w.contactId)).length;
 return {organizationId,userId:user._id,eligible,stats,byList,keys:keys.size,used,debits,sizes:sets.map(s=>s.size),ready:!!org.toolsUnlockedAt,
   prior:!!pass,same:pass?.title===${json(title)},total:pass?.total,starter:pass?.starter,includeAge:pass?.includeAge};
`);
const current=snapshot();
check(current,"List, user or membership changed");
const {organizationId,userId,eligible, ...info}=current;
output("snapshot",{...info,count:eligible.length});
check(current.ready && current.keys===1964 && current.sizes[0]===970 && current.sizes[1]===1036,"Scope changed");
const progress=()=>{
 const s=run("freePass:status",{organizationId,automatic:true},userId);
 if(!s) return null;
 check(s.title===title && s.total===1352 && s.automatic && s.starter && s.includeAge,"Unexpected run");
 const {state,total,completed,searches,skipped,errors,screen,emails,agesAdded,waitReason,submitted,screened,round,updated,wake}=s;
 output("progress",{state,total,completed,searches,skipped,errors,screen,emails,agesAdded,waitReason,submitted,screened,round,updated:new Date(updated).toISOString(),wake:wake?new Date(wake).toISOString():undefined});
 check(!submitted&&!screened,"Unexpected follow-up");
 return s;
};
if(current.prior && current.same)progress();

if(!current.prior && process.env.GITHUB_RUN_ATTEMPT==="1"){
  check(eligible.length===1352 && current.stats.individual===1353 && current.stats.crm===1 &&
    current.used+eligible.length<=2500 && flags.freeDiscovery.exa===true && flags.freeDiscovery.treg===true &&
    flags.simulatedLookups===false && starterCheck.hasKey && starterCheck.canNormalize, "Safety check failed");
  if(!starterCheck.flagTrue){
    const normalized=spawnSync('../../node_modules/.bin/convex',['env','set','OUTREACH_EXA_STARTER_ONLY','true'],
      {stdio:'ignore',timeout:30000,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
    check(normalized.status===0,"Could not normalize Starter toggle");
    output("normalized",{starter:true});
    await new Promise(r=>setTimeout(r,3000));
  }
  const confirmed=run('outreach:readiness',{});
  check(confirmed.starterSearch===true && confirmed.freeDiscovery.exa===true && confirmed.freeDiscovery.treg===true &&
    confirmed.simulatedLookups===false,"Starter not ready");
  const fresh=snapshot();
  check(fresh && !fresh.prior && fresh.ready && fresh.keys===1964 && fresh.organizationId===organizationId &&
        fresh.userId===userId && fresh.used+eligible.length<=2500 && json(fresh.eligible)===json(eligible),"Scope or run changed");
  const started=run("freePass:start",{organizationId,title,contactIds:eligible,automatic:true,includeAge:true},userId);
  output("started",{count:eligible.length,starter:confirmed.starterSearch});
  const state=progress();
  check(state && state.passId===started,"Unexpected pass");
  await new Promise(r=>setTimeout(r,12000));
  progress();
}
