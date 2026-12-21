import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('MIDLAND',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
const title='Midland unimproved land · 5–50 & 0.90–1.10 acres';
function run(name,args,user){
  check(['--inline-query','outreach:readiness','freePass:status'].includes(name),'Unsupported operation');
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
 const pass=await ctx.db.query('outreachFreePasses').withIndex('by_org',q=>q.eq('organizationId',organizationId)).order('desc').first();
 const groups=await Promise.all(ids.map(id=>ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',id)).collect()));
 if(groups.some((g,i)=>g.some(m=>m.organizationId!==organizationId)||g.length!==lists[i].rowCount))return null;
 const sets=groups.map(g=>new Set(g.map(m=>m.contactId)));
 const contacts=[...new Set(sets.flatMap(g=>[...g]))];
`;
const scope=read(base+`
 return {organizationId,userId:user._id,prior:!!pass,same:pass?.title===${json(title)},sizes:sets.map(g=>g.size),count:contacts.length,
   wallet:org.walletBalanceCents??0,free:org.outreachFreeUsed??0,ready:!!org.toolsUnlockedAt};
`);
check(scope,'Verify current list scope, organization and owner');
const {organizationId,userId}=scope;
output('scope',{sizes:scope.sizes,unique:scope.count,prior:scope.prior,ready:scope.ready});
check(scope.sizes[0]===970 && scope.sizes[1]===1036 && scope.count===1964 && scope.ready,'Scope changed');
function coverage(){
 const a=read(base+`
 if(!pass || pass.title!==${json(title)} || pass.total!==1963)return null;
 const held=new Set(),waiting=new Set(),pendingMail=new Set();
 const phoneSources={};
 const later=new Set(pass.ids.slice(pass.cursor));
 const statsRun={cursor:pass.cursor,remainingCompanies:0,deferred:pass.deferred.length,unverified:0};
 const ledger=await ctx.db.query("walletTransactions").withIndex("by_organization",q=>q.eq("organizationId",organizationId).gte("_creationTime",pass._creationTime)).collect();
 const keySet=new Set(contacts);
 statsRun.ownerDebits=ledger.filter(w=>w.amountCents<0 && keySet.has(w.contactId)).length;
 const exa=await ctx.db.query('sourcePace').withIndex('by_source',q=>q.eq('source','exa-keyless')).first();
 statsRun.exaPaused=(exa?.nextAt??0)>Date.now()+46000;
 const keys=new Set(), eligible=[], stats={};
 for(let i=0;i<contacts.length;i+=40){
   const batch=await Promise.all(contacts.slice(i,i+40).map(id=>ctx.db.get(id)));
   if(pass)await Promise.all(batch.filter(c=>c?.company && c.organizationId===organizationId).map(async c=>{
     const record=await ctx.db.query('outreachFreeCandidates').withIndex('by_contact',q=>q.eq('contactId',c._id)).first();
     if(record?.organizationId===organizationId){
       if(record.phone){held.add(c._id);const src=record.phone.source;phoneSources[src]=(phoneSources[src]??0)+1;}
       if(record.pending)pendingMail.add(c._id);
     }
     if(later.has(c._id))statsRun.remainingCompanies++;
   }));
   for(const c of batch){
     if(!c || c.organizationId!==organizationId || !c.key || !sets.every((s,j)=>s.has(c._id)===c.listIds.includes(ids[j])))return null;
     keys.add(c.key);
     const blocked=c.leadId || c.clientId || c.afterLookup || ["skip","not_interested","lead","client","done"].includes(c.status) ||
       c.email?.state==='opted_out' || c.note?.startsWith('Sample') || c.unlock?.simulated ||
       Object.values(c.enrichment??{}).some(v=>v?.simulated||v?.status==='running');
     if(!blocked)eligible.push(c._id);
     else {
       const reason=c.email?.state==='opted_out'?'optedOut':c.clientId?'client':c.leadId?'lead':c.afterLookup?'pendingChange':
         ["skip","not_interested","lead","client","done"].includes(c.status)?c.status:'sampleOrInProgress';
       stats[reason]=(stats[reason]??0)+1;
     }
     const phone=!!c.phones?.length && !c.enrichment?.phone?.simulated;
     const email=!!c.emails?.length && !c.enrichment?.email?.simulated;
     const pending=held.has(c._id)&&!phone;
     for(const name of ['union',sets[0].has(c._id)?'large':null,sets[1].has(c._id)?'small':null].filter(Boolean)){
       const t=stats[name]??={owners:0,companies:0,phones:0,emails:0,both:0,verified:0,candidates:0,bothIncludingCandidates:0,eitherIncludingCandidates:0,skipped:0};
       t.owners++; if(c.company!==undefined&&!c.kinds.includes('realtor'))t.companies++;
       if(phone)t.phones++; if(email)t.emails++; if(email&&phone)t.both++; if(email&&c.emails.some(e=>e.verified))t.verified++;
       if(pending)t.candidates++; if(email&&(phone||pending))t.bothIncludingCandidates++; if(email||phone||pending)t.eitherIncludingCandidates++;
       if(blocked)t.skipped++;
     }
   }
 }
 statsRun.unverified=pendingMail.size; statsRun.phoneSources=phoneSources;return {stats,statsRun,keys:keys.size,unchanged:org.walletBalanceCents===${scope.wallet}&&(org.outreachFreeUsed??0)===${scope.free},
   same:pass?.title===${json(title)},newPass:!pass,blocked:pass?.blocked??[],round:pass?.round};
 `);
 check(a && a.keys===1964 && a.stats.union.owners===1964,'Contact membership mismatch');
 output('coverage',a.stats);output('run',a.statsRun);output('checks',{walletUnchangedDuringCheck:a.unchanged,round:a.round,blocked:a.blocked});
 return a;
}
const flags=run('outreach:readiness',{});
output('sourceFlags',{exa:flags.freeDiscovery.exa,treg:flags.freeDiscovery.treg,screening:flags.bulkDnc.screening});
const report=coverage();
check(scope.same && report.same,'No matching free pass');
const s=run('freePass:status',{organizationId},userId);
check(s && s.title===title && s.total===1963,'Verify the run in Outreach');
const {state,completed,total,skipped,errors,emails,screen,people,submitted,screened,deferred,round,wake,updated}=s;
output('progress',{state,completed,total,skipped,errors,emails,screen,people,submitted,screened,deferred,round,next:wake?new Date(wake).toISOString():undefined,asOf:new Date(updated).toISOString()});
check(!submitted&&!screened,'External follow-up detected');
