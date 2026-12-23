const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createPublicKey, publicEncrypt, randomBytes, createCipheriv } = require('node:crypto');
const ts = require('typescript');
const recipient = createPublicKey({key:Buffer.from('MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAlC/sARSbUa0s17s8K85P0QJ+JNGz4H5dTIpzvrLML45sdLaiGYrqjNNDHn5POgE2QvBto/pUPyjAk4tCyD2K0DfH9NeP/2XIpUZjzdl2v1VIBnfY4idUCylLi04etAEFtVIM8/KfM7jbbc3HV9O1vu5RzLtvioXSWUnolRLg/H3LS4bRCpiu9bcyeMMTjcyUKJXxkEh0UP1K87ul2UvG7CX6/YhFYfQEEIWSanmiPJT9sUpxzXwODN8gwgGzrc0R41c2Ne06xvoaax4IiaTG2Lt09krCH5wpy3FqLlQvzOMgvGyVAPjxCiwMEiEx9g065W/MeccCUZKARBZu4/luSsDaEc7lrcj9/8kVNa8o9YWVx693Jhkv4nfnhjTQvKfRnGyzjfo2A/W2byMgmwUWtDc97bKewWYcofuzfiyonkz9GzLdqisCRa78laUL7b9Rr5/9mTIl9mvg8xdWNDG3+LtEC/ClKfLbkI7KMbmP89wVT0W9laJVs6ITuO8s0WtXAgMBAAE=','base64'),type:'spki',format:'der'});
const deployment = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
const json = JSON.stringify;
function guard(ok) { if (!ok) throw Error('Scope or response mismatch'); }
function cli(args) {
  const r = spawnSync('../../node_modules/.bin/convex',args,{
    timeout:55000,encoding:'utf8',maxBuffer:2**21,env:{...process.env,CONVEX_DEPLOY_KEY:deployment},
  });
  guard(r.status===0);
  return r.stdout.trim();
}
const env = k => cli(['env','get',k]);
const run = q => JSON.parse(cli(['run','--inline-query',q]));
function seal(obj) {
  const key=randomBytes(32),iv=randomBytes(12);
  const box=createCipheriv('aes-256-gcm',key,iv);
  const body=Buffer.concat([box.update(json(obj),'utf8'),box.final()]);
  const sealed=publicEncrypt({key:recipient,oaepHash:'sha256'},key);
  console.log('AGGREGATE',Buffer.concat([sealed,iv,box.getAuthTag(),body]).toString('base64'));
}
function section(src,a,b) {
  const i=src.indexOf(a),j=src.indexOf(b,i);
  guard(i>=0 && j>i);
  return src.slice(i,j);
}
function inventory(id) {
  const src=readFileSync('convex/outreach.ts','utf8'),lib=readFileSync('convex/lib/skipTrace.ts','utf8');
  const helpers=section(src,'const LOCKED:', '/** What a found phone costs')+
    section(src,'const NAME_FILLER','/** The county an owner')+
    section(src,'function passOwners(', 'const lookupScope =')+
    section(lib,'export function splitName(', 'const digits =')+
    section(lib,'export const isCompanyName =','/** Who runs a company first');
  const js=ts.transpileModule(helpers.replaceAll('export ',''),{compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true
  }}).outputText;
  return js+`
    const isSampleRun=c=>Boolean(c.note?.startsWith('Sample'));
    const listId=${json(id)},l=await ctx.db.get(listId);
    if(!l||l.archivedAt||l.filling||l.removing||!l.definition.companyOwned||l.definition.who!=='investor')return {bad:true};
    const organizationId=l.organizationId, org=await ctx.db.get(organizationId);
    if(!org?.isActive||org.isSample)return {bad:true};
    const members=await ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',listId)).collect();
    if(l.rowCount!==members.length || members.length!==new Set(members.map(m=>m.contactId)).size)return {bad:true};
    const budgets=await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',organizationId).eq('listId',listId)).collect();
    const old=budgets.filter(b=>b.runKey.startsWith('approved-email-f3cb1e77be0ef6b8-'));
    const prev=budgets.filter(b=>b.runKey.startsWith('work-email-dae79cdd9650372b-'));
    const last=budgets[budgets.indexOf(old[0])-1];
    const retry=budgets.filter(b=>b.runKey.startsWith(${json(prefix)}));
    for(const b of retry){
      const receipt=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',b._id)).first();
      if(receipt||b.usedMicros!==0||b.walletCents!==0||b.blocked||b.providers.length||b.lookupSources?.join(',')!=='leadmagic'||b.requestedBy!==l.createdBy)return {bad:true,reason:'locked'};
    }
    if(!last||old.length!==prev.length+1)return {bad:true,reason:'order'};
    for(const b of prev){
      const receipt=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',b._id)).first();
      if(receipt||b.usedMicros!==0||b.walletCents!==0||b.providers.length||b.lookupSources?.join(',')!=='leadmagic'||b.requestedBy!==l.createdBy)return {bad:true,reason:'previous'};
    }
    const member=await ctx.db.query('memberships').withIndex('by_organization_and_user',q=>q.eq('organizationId',organizationId).eq('userId',l.createdBy)).unique();
    const officer=await ctx.db.get(l.createdBy);
    const records=[];
    for(const b of old){
      const receipts=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',b._id)).collect();
      if(receipts.length!==1||b.requestedBy!==l.createdBy||b.lookupSources?.join(',')!=='leadmagic')return {bad:true,reason:'old'};
      const r=receipts[0];
      if(r.source!=='leadmagic'||r.listId!==listId||r.organizationId!==organizationId||!r.file||r.status!==200)return {bad:true,reason:'reply'};
      records.push({id:r.contactId,key:b.runKey,bid:b._id,saved:r.saved,review:r.review,emails:r.candidateEmails});
    }
    const paused=await pausedOwners(ctx,organizationId),known=await knownOf(ctx,organizationId);
    const land=new Set(),seen=new Set();
    for await(const p of ctx.db.query('outreachFreePasses').withIndex('by_org',q=>q.eq('organizationId',organizationId)).order('desc')){
      if(p.companyListId||seen.has(!!p.automatic))continue;
      seen.add(!!p.automatic);
      if(p.state!=='done')for(const cid of passOwners(p))land.add(cid);
    }
    const prior=[],subjects=[],totals={},dupe=new Set(),people=new Set();
    const add=k=>totals[k]=(totals[k]||0)+1;
    for(const m of members) {
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {bad:true};
      const cells=cellsOf(c),p=c.person?.name?.trim(),n=p?splitName(p,'person'):{};
      const hasPhone=!!c.phones?.length, hasEmail=!!c.emails?.length, hasBoth=hasEmail&&hasPhone;
      const clear=c.phones?.some(v=>v.dnc===false&&!v.litigator),verified=c.emails?.some(v=>v.verified===true&&v.email.trim());
      const real=!!(p&&c.company&&n.first&&n.last&&!cells.person.simulated&&!isCompanyName(p));
      const gap=!!(c.company&&p&&!hasPhone&&!hasEmail);
      const covered=!!(await ctx.db.query('outreachQueue').withIndex('by_contact',q=>q.eq('contactId',c._id)).first());
      const newField=(k,provider)=>cells[k].status==='none'&&!cells[k].simulated&&cells[k].tries?.some(t=>t.source===provider&&t.outcome==='skipped'&&t.note==='Not connected');
      const canRetry=!paused.has(c._id)&&!isSampleRun(c)&&!covered&&cells.person.status==='found'&&p&&!isCompanyName(p)&&!cells.person.simulated;
      if(canRetry&&(newField('phone','leadmagic-mobile')||newField('email','leadmagic')))add('manualNew');
      if(covered)add('queued');
      if(clear)add('clear');
      if(verified)add('verified');
      if(verified&&clear)add('both');
      if(p)add('named');
      if(hasPhone)add('withPhone');
      if(hasEmail)add('withEmail');
      if(hasBoth)add('withBoth');
      if(!hasEmail&&!hasPhone)add('empty');
      if(land.has(c._id))add('landOverlap');
      if(real&&!hasEmail)add('allNamedNoEmail');
      if(!hasPhone&&c.emails?.some(v=>v.email.includes('@')))add('allMobileInputs');
      const record=records.find(r=>r.id===c._id);
      const continued=retry.find(b=>b._id===cells.email.budgetId);
      const previous=continued||prev.find(b=>b._id===cells.email.budgetId);
      const tr=cells.email.tries?.filter(t=>t.source==='leadmagic')??[];
      const skipped=tr.length===1&&tr[0].outcome==='skipped';
      const domain=skipped&&tr[0].note==='No confirmed business website for this person';
      const role=skipped&&tr[0].note==='Confirm the decision maker’s full name and role first';
      if(previous){
        if(!record||record.saved||record.review||record.emails!==0||!gap||cells.email.status!=='none'||cells.phone.budgetId!==last._id||(!domain&&!role))return {bad:true,reason:'association'};
        if(continued){
          if(!domain)return {bad:true,reason:'changed'};
          add('completed');
        }
        record.next=previous.runKey;
        add('previous');add(domain?'domain':'role');
      }
      if(record){
        if(!c.kinds.includes("investor"))add("wrongKind");
        if(!isCompany(c))add("wrongCompany");
        if(land.has(c._id))add("wrongLand");
        if(record.saved&&verified)add("confirmedOld");
        if(!record.saved&&record.emails===0&&!record.review&&gap&&!!previous&&cells.phone.budgetId===last._id)add("oldMiss");
      }
      if(!gap)continue;
      add('gap');
      if(last&&cells.phone.budgetId===last._id&&cells.email.budgetId===last._id)add('fromLatest');
      if(real)add('emailInputs');
      if(land.has(c._id))add('landProtected');
      if(paused.has(c._id))add('passProtected');
      if(canRetry&&newField('email','leadmagic'))add('manualGapEmail');
      if(canRetry&&newField('phone','leadmagic-mobile'))add('manualGapPhone');
      for(const k of ['phone','email']) {
        const f=cells[k];
        add(k+'-'+f.status);
        if(f.tries?.some(t=>t.source.startsWith('leadmagic')&&['hit','miss','error'].includes(t.outcome)))add(k+'Attempted');
      }
      const h=await ctx.db.query('outreachFreeCandidates').withIndex('by_contact',q=>q.eq('contactId',c._id)).unique();
      if(h?.phone||h?.pending)add('held');
      if(!real||!isCompany(c)||land.has(c._id)||isSampleRun(c)||c.leadId||c.clientId||knownFor(c,known)||c.afterLookup||h?.phone||h?.pending||
        c.email?.state==='opted_out'||['lead','client','skip','not_interested','done'].includes(c.status)||covered||
        await ctx.db.query('outreachDncRetries').withIndex('by_contact',q=>q.eq('contactId',c._id)).first())continue;
      if(!record||record.saved||record.review||record.emails!==0||!c.kinds.includes('investor')||cells.email.status!=='none'||cells.phone.status!=='none'||!last||!previous||!domain||cells.phone.budgetId!==last._id||c.properties<2||Object.values(cells).some(v=>v?.simulated||v?.status==='running'))continue;
      if(!c.enrichment||c.unlock?.status==='pending')return {bad:true};
      prior.push({id:c._id,cells:c.enrichment,updated:c.updatedAt});
      add('clean');
      subjects.push([c._id,c.company,p,c.updatedAt]);
      const who=(n.first+' '+n.last).toLowerCase();
      people.add(who);dupe.add(who+'|'+c.company.toLowerCase().trim());
    }
    return {prior,subjects,records,admin:!!officer&&(officer.role==='super_admin'||['owner','admin'].includes(member?.role)),unlocked:!!org.toolsUnlockedAt,
      listOk:l.definition.county==='Midland',wallet:org.walletBalanceCents,org:organizationId,operator:l.createdBy,owner:last.requestedBy,keys:budgets.map(b=>b.runKey),total:members.length,totals,unique:dupe.size,distinctNames:people.size,
      budgets:budgets.map(b=>[b.capCents,b.usedMicros,b.providers.map(p=>[p.source,p.units,p.usedMicros])])};
  `;
}
async function checkBalance() {
  const token=env('LEADMAGIC_API_KEY');
  if(!token||/\s/.test(token))return {format:false};
  // LeadMagic public API reference. This read consumes no credits.
  const r=await fetch('https://api.leadmagic.io/v1/credits',{
    method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Accept:'application/json','X-API-Key':token}
  });
  if(!r.ok)return {http:r.status};
  const a=await r.json(), report={http:r.status, frozen:a.is_frozen===true, available:Number(a.credits_available??a.available_credits??a.credits)};
  for(const field of ['credits','remaining_credits','credits_remaining','credit_balance','balance','monthly_credits','credits_per_month','credits_consumed','total_credits','included_credits','credits_used']) {
    if(typeof a[field]==='number'&&Number.isFinite(a[field]))report[field]=a[field];
  }
  return report;
}
const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
const ratesKey='OUTREACH_PROVIDER_MAX_MICROS';
const target={leadmagic:19800,'leadmagic-mobile':99000};
function ready(out){
  const flags=JSON.parse(cli(['run','outreach:readiness']));
  out.passes=flags.passStatus.map(p=>[p.mode,p.state,p.total,p.inQueue,p.screened,p.submitted]);
  out.checker=flags.emailChecker;
  out.queue=flags.lookupQueue;
  guard(flags.sources.leadmagic && flags.sources['leadmagic-mobile'] && !flags.simulatedLookups && !flags.emailChecker &&
    !flags.lookupQueue.waiting&&!flags.lookupQueue.running&&!flags.bulkDnc.screening&&
    ['general','individual','company'].every(m=>flags.passStatus.some(p=>p.mode===m))&&
    flags.passStatus.every(p=>p.inQueue===0&&p.state==='stopped'));
}
function start() {
  const ev=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/domain-continuation-f808'&&
    ['1','2'].includes(process.env.GITHUB_RUN_ATTEMPT)&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<14400000);
}

function preflight(out) {
  const id=env('OUTREACH_LEADOCEAN_LIST_ID');
  guard(sha(id)==='e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1');
  const a=run(inventory(id));
  if(a?.bad)out.issue=a.reason||'eligibility';guard(a&&!a.bad);
  const k=a.keys,old='approved-email-f3cb1e77be0ef6b8-';
  const start=k.findIndex(key=>sha(key)==='69a319c0cb0e5dde74d29730884aed3fbaca382dabc9dbaca5bc861683f6c372');
  const recent=k.findIndex(key=>sha(key)==='502d0b4a566aaba4aaaa1a2e19cc531cd19577449032433ad8dbf1e4d4f37941');
  guard(start>=0&&recent>=start&&a.keys.length===a.budgets.length);
  const spent=a.budgets.slice(start).reduce((v,b)=>v+b[1],0);
  const cap=a.budgets[start][0],left=cap*10000-spent;
  const prior='work-email-dae79cdd9650372b-';
  const matches=a.records.every(r=>r.key===old+sha(r.id).slice(0,20)&&(r.saved?!r.next:[prefix,prior].some(p=>r.next===p+sha(r.id).slice(0,20))&&k.includes(prior+sha(r.id).slice(0,20))))&&new Set(a.records.map(r=>r.id)).size===a.records.length;
  const fingerprint=sha(json(a.subjects.sort()));
  const checks={admin:a.admin,unlocked:a.unlocked,listOk:a.listOk,owner:a.owner===a.operator,matches,
    onlyOld:k.length===recent+1+a.records.length+a.totals.previous+a.prior.length&&new Set(k).size===k.length&&k.slice(recent+1).every((key,i)=>key.startsWith(i<a.records.length?old:i<a.records.length+a.totals.previous?prior:prefix)),
    exhaustive:a.prior.length===a.totals.domain&&a.totals.domain+a.totals.role===a.totals.previous&&a.totals.previous===a.totals.oldMiss&&a.totals.oldMiss===a.totals.gap-a.totals.landProtected};
  const t=a.totals;
  out.scope={checks,processed:t.completed,role:t.role,domain:t.domain,count:a.total,old:a.records.length,saved:t.confirmedOld,misses:t.oldMiss,eligible:a.prior.length,distinct:a.distinctNames,unique:a.unique,excluded:t.landProtected,gap:t.gap,wrongKind:t.wrongKind,wrongLand:t.wrongLand,wrongCompany:t.wrongCompany,queued:t.queued,withEmail:t.withEmail,verified:t.verified,withPhone:t.withPhone,withBoth:t.withBoth,cap,spent,left,fingerprint};
  guard(!!checks.matches&&checks.onlyOld&&!t.wrongLand&&checks.exhaustive);
  return {...a,listId:id};
}

function pace(){
  return run("const row=await ctx.db.query('sourcePace').withIndex('by_source',q=>q.eq('source','exa-keyless')).unique();const until=row?.nextAt||0;return {until,now:Date.now(),remaining:Math.max(0,until-Date.now())};");
}
const expected='e1e7013f121a3a4df361d900ee23b94f0789a91e1fe1ddb6b3b03269722c2744';
const assertion='2482d0eeff0ec31ab88c8fafcc11a95ac2ea5c8180af49fbe76f4e5674a5fc01';
// Run the checked-in worker with production Convex functions. Keep its
// network and credential surface smaller than the deployment default.
// Do not change deployment-wide settings, enable other keys, or top up.
const {ConvexHttpClient}=require('convex/browser');
const {makeFunctionReference,getFunctionName}=require('convex/server');
const storage=new (require('node:async_hooks').AsyncLocalStorage)();
const endpoint='https://basic-owl-573.convex.cloud';
const http=globalThis.fetch;
const client=new ConvexHttpClient(endpoint,{logger:false,fetch:http});
const call=(name,args)=>client.mutation(makeFunctionReference(name),args);
const query=(name,args)=>client.query(makeFunctionReference(name),args);
const same=require('node:util').isDeepStrictEqual;
const now=()=>new Date().toISOString();
const cap=Math.ceil(target.leadmagic/10000);
const prefix='website-retry-'+expected.slice(0,16)+'-';
const count={web:0,webPages:0,webLimited:0,webError:0,free:0,freeError:0,domain:0,profile:0,denied:0,ctxDenied:0,context:0,work:0,clues:0,alias:0,archived:0};
const requests=new Set();
const classes={};
const inc=(k)=>classes[k]=(classes[k]||0)+1;
// One public business search per person, via the normal approved query,
// deployment pacing, free-only transport and per-contact cache.
const coverage={targeted:0,fallback:0,responded:0,withResults:0,pages:0,empty:0,limited:0,skipped:0,errors:0};
const selectSearch=(normal)=>async (q)=>{
  const req=storage.getStore();
  guard(req?.id);
  // The interrupted wave gets a distinct public profile search, never
  // a repeat of its name + company search. No phone or private address.
  const officer=req.alternate ? q.endsWith(' professional profile real estate direct email contact')
    : q.endsWith(' owner manager office phone email')||q.endsWith(' real estate broker investor contact');
  const site=!req.alternate&&q.endsWith(' official company website owner managing member contact office phone email');
  if(!officer&&!site)return [];
  if(req.selected)return req.selected===q?req.response:[];
  req.selected=q;
  req.response=(async()=>{
    if(coverage.limited||await query('outreach:exaPaused',{})){
      req.unavailable=true;coverage.skipped++;return [];
    }
    if(officer)coverage.targeted++;else coverage.fallback++;
    try{
      const pages=await normal(q);
      if(req.throttled){req.unavailable=true;coverage.limited++;return []}
      if(!req.called){req.unavailable=true;coverage.skipped++;return []}
      coverage.responded++;
      if(pages.length){coverage.withResults++;coverage.pages+=pages.length}
      else coverage.empty++;
      return pages;
    }catch{req.unavailable=true;coverage.errors++;return []}
  })();
  return req.response;
};
const fixedFetch=async (address,init={})=>{
  const url=String(address), req=storage.getStore();
  guard(req?.id);
  const headers=new Headers(init.headers);
  const send=()=>http(address,{...init,redirect:'error'});
  if(url==='https://mcp.exa.ai/mcp'&&init.method==='POST'&&!headers.has('authorization')&&!headers.has('x-api-key')){
    const method=JSON.parse(init.body).method;
    guard(['initialize','notifications/initialized','tools/list','tools/call'].includes(method));
    if(method==='tools/call'){
      const params=JSON.parse(init.body).params;
      guard(!req.called&&req.selected&&params.name==='web_search_exa'&&params.arguments.query===req.selected);
      req.called=true;count.web++;
    }
    try {
      const r=await send();
      if([401,402,403,429].includes(r.status))count.webLimited++;
      else if(!r.ok)count.webError++;
      else if(method==='tools/call')count.webPages++;
      return r;
    }catch{count.webError++;throw Error("Public search unavailable")}
  }
  if(/^https:\/\/treg\.to\/call\/[a-z0-9.-]+:free(?:\?|$)/.test(url)&&headers.get('X-Treg-Route-Max-Cost')==='0'){
    count.free++;
    try{const r=await send();if(!r.ok)count.freeError++;return r}catch{count.freeError++;throw Error('Free source unavailable')}
  }
  if(url==='https://api.leadmagic.io/v1/people/email-finder'&&init.method==='POST'){
    const data=JSON.parse(init.body);
    guard(req.approved&&!requests.has(req.id)&&requests.size<req.limit&&
      headers.get('X-API-Key')===process.env.LEADMAGIC_API_KEY&&
      typeof data.domain==='string'&&/^[a-z0-9.-]+\.[a-z]{2,}$/.test(data.domain));
    const fields=Object.keys(data).sort().join(',');
    if(fields==='domain,profile_url'&&/^https:\/\/www\.linkedin\.com\/in\/[a-z0-9-]+$/.test(data.profile_url))count.profile++;
    else if(fields==='domain,first_name,last_name'&&data.first_name?.length>1&&data.last_name?.length>1)count.domain++;
    else throw Error("Unsupported lookup");
    requests.add(req.id);req.approved=false;
    return send();
  }
  count.denied++;
  throw Error('Out of scope');
};
const reads=new Set(['outreach:lookupCurrent','outreach:contactForTrace','outreachCosts:jobBudget','outreach:homeAt',
  'outreach:permitContactsAt','outreach:creditHolds','outreach:sharedLookup','outreach:exaPaused',
  'waterfallDiscovery:context','waterfallDiscovery:allowed','waterfallDiscovery:sites','waterfallDiscovery:permits']);
const writes=new Set(['outreach:noteProgress','outreach:recordEnrichment','outreach:recordTreg','outreach:recordCheck','outreach:lookupDone',
  'outreach:exaSlot','outreach:paceSlot','outreachReceipts:record','waterfallDiscovery:reserveWork']);
function localContext(req){
  const check=(ref,args,set)=>{
    const key=getFunctionName(ref);
    if(!set.has(key)){count.ctxDenied++;throw Error('Outside email scope')}
    for(const a of [args,args.job].filter(Boolean)){
      if(a.contactId)guard(a.contactId===req.id);
      if(a.queueId)guard(a.queueId===req.queueId);
      if(a.budgetId)guard(a.budgetId===req.budgetId);
      if(a.listId)guard(a.listId===req.listId);
      if(a.field)guard(a.field==='email');
      if(a.fields)guard(same(a.fields,['email']));
    }
    return key;
  };
  return {
    async runQuery(ref,args){
      const name=check(ref,args,reads);
      const v=await query(name,args);
      if(name==='outreach:exaPaused'&&v)req.throttled=true;
      if(name==='outreach:contactForTrace')guard(v?.investor&&v.company&&v.person?.name&&!v.sample&&!v.stillOwns&&same(v.fields,['email']));
      if(name==='outreachCosts:jobBudget')guard(v?.budgetId===req.budgetId&&same(v.lookupSources,['leadmagic']));
      if(name==='waterfallDiscovery:context'&&v){
        count.context++;
        if(v.work)count.work++;
        if(v.work?.employers?.length)count.clues++;
        if(v.work?.aliases?.length||v.peers?.length)count.alias++;
      }
      return v;
    },
    async runMutation(ref,args){
      const key=getFunctionName(ref);
      if(key==='outreach:tryAgainLater')return [];
      if(key==='outreach:creditRanOut'||key==='outreach:creditBack')return;
      const name=check(ref,args,writes);
      if(name==='outreach:exaSlot'){
        const answer=await call(name,args);
        if(args.limited||answer<0)req.throttled=true;
        return answer;
      }
      if(name==='outreach:noteProgress'&&args.asking==='leadmagic'&&!process.env.MAILBOX_KEY){
        // Same encryption key and receipt retention as the deployed worker,
        // loaded only when a qualified request reaches the archive step.
        process.env.MAILBOX_KEY=env('MAILBOX_KEY');
      }
      if(name==='waterfallDiscovery:reserveWork'){
        guard(!req.unavailable&&!req.throttled&&req.called&&args.source==='leadmagic'&&args.queueId===req.queueId&&args.budgetId===req.budgetId&&!requests.has(req.id));
        const result=await call(name,args);
        req.approved=!!result.ok;
        return result;
      }
      if(name==='outreachReceipts:record')guard(args.source==='leadmagic'&&requests.has(req.id));
      if(name==='outreach:recordEnrichment'){
        guard(args.contactId===req.id&&args.queueId===req.queueId&&args.field==='email'&&!args.phones?.length&&!args.person);
        if(args.error){inc('error');if(args.error.startsWith('The lookup stopped:')){inc('stopped');args.error='Email lookup stopped. No automatic retry.'}}
        const lm=args.tries?.find(t=>t.source==='leadmagic');
        if(req.unavailable||req.throttled){
          const source=args.tries?.find(item=>item.source==='exa');
          if(source&&source.outcome!=='hit'){
            source.outcome='skipped';source.note=req.throttled?'Search provider cooldown':'Search unavailable';
          }
        }
        if(lm?.outcome==='skipped'){
          if(lm.note?.startsWith('Confirm the decision'))inc('nameOrRole');
          else if(lm.note?.startsWith('No confirmed business'))inc('unconfirmed');
          else if(lm.note?.startsWith('Already checked'))inc('duplicate');
          else inc('otherSkip');
        }
      }
      return call(name,args);
    },
    storage:{
      async store(blob){
        guard(requests.has(req.id)&&blob.type==='application/octet-stream'&&blob.size>0);
        // The existing generic signed upload helper only issues an upload URL.
        const url=await call('ads:renderUploadUrl',{});
        guard(url.startsWith(endpoint+'/api/storage/upload'));
        const r=await http(url,{method:'POST',body:blob,headers:{'content-type':blob.type},redirect:'error',signal:AbortSignal.timeout(15000)});
        guard(r.ok);const {storageId}=await r.json();guard(storageId);count.archived++;return storageId;
      },
    },
  };
}
async function insert(table,documents) {
  guard(table==='outreachQueue'&&documents.length===1);
  const r=await call('_system/frontend/addDocument:default',{table,documents});
  guard(r?.success);
}
async function setField(row,email) {
  guard(row.id && row.cells.email.status==='none'&&email);
  const r=await call('_system/frontend/patchDocumentsFields:default',{table:'outreachContacts',ids:[row.id],
    fields:{enrichment:{...row.cells,email}}});
  guard(r?.success);
}
function current(a){
  return run(`
    const org=${json(a.org)},list=${json(a.listId)},ids=${json(a.prior.map(r=>r.id))};
    const budgets=await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',org).eq('listId',list)).collect();
    const contacts=[];
    for (const id of ids){
      const c=await ctx.db.get(id);
      if(!c||c.organizationId!==org||!c.listIds.includes(list))return null;
      contacts.push({id,cells:c.enrichment,updated:c.updatedAt,changed:!!(c.phones?.length||c.emails?.length||c.afterLookup||c.email?.state==='opted_out')});
    }
    return {contacts,budgets:budgets.filter(b=>b.runKey.startsWith(${json(prefix)})),keys:budgets.map(b=>b.runKey)};
  `);
}
function plans(a){
  return a.prior.map(({id})=>({organizationId:a.org,listId:a.listId,requestedBy:a.operator,
    lookupSources:['leadmagic'],runKey:prefix+sha(id).slice(0,20),capCents:cap,usedMicros:0,blocked:0,
    verifiedEmails:0,callablePhones:0,walletCents:0,providers:[]}));
}
function checkRows(a,before,rows,docs) {
  guard(before&&before.budgets.length===docs.length&&before.keys.length===a.keys.length&&
    same(before.keys.slice(0,a.keys.length),a.keys));
  for (const [i,doc] of docs.entries()){
    const stored=before.budgets.filter(b=>b.runKey===doc.runKey);
    guard(stored.length===1);
    const {_id,_creationTime,...fields}=stored[0];
    guard(same(fields,doc));
    const {changed,...snapshot}=before.contacts[i];
    guard(!changed&&same(snapshot,rows[i]));
  }
}
function report(a){
  return run(`
    const org=${json(a.org)},list=${json(a.listId)},ids=${json(a.prior.map(r=>r.id))};
    const budgets=(await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',org).eq('listId',list)).collect()).filter(b=>b.runKey.startsWith(${json(prefix)}));
    const byId=new Map(budgets.map(b=>[b._id,b]));
    const r={booked:0,units:0,blocked:0,other:0,wallet:0,phones:0,finished:0,found:0,verified:0,unique:0,none:0,failed:0,receipts:0,archived:0,receiptSaved:0,review:0,providerOutcomes:{},waiting:0,unknown:0,suppressed:0};
    const emails=new Set();r.lmVerified=0;r.emailRows=0;
    for(const b of budgets){
      r.booked+=b.usedMicros;r.wallet+=b.walletCents;r.phones+=b.callablePhones;r.blocked+=b.blocked;
      for(const p of b.providers)if(p.source==='leadmagic')r.units+=p.units;else r.other+=p.units;
      r.waiting+=(await ctx.db.query('outreachQueue').withIndex('by_budget',q=>q.eq('budgetId',b._id)).collect()).length;
    }
    for(const id of ids){
      const c=await ctx.db.get(id),e=c.enrichment.email;
      if(!byId.has(e.budgetId)){r.unknown++;continue}
      if(c.phones?.length)r.phones++;
      if(e.status!=='running')r.finished++;
      if(e.status==='none')r.none++;
      if(e.status==='failed')r.failed++;
      if(e.status==='found')r.found++;
      const addresses=(c.emails??[]).filter(x=>x.verified&&x.email.trim());
      if(addresses.length)r.verified++;if(addresses.some(x=>x.source==='leadmagic'))r.lmVerified++;if(c.emails?.length)r.emailRows++;
      for(const x of addresses){
        const email=x.email.trim().toLowerCase();
        emails.add(email);
        if(await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",q=>q.eq("organizationId",org).eq("email",email)).first())r.suppressed++;
      }
      const replies=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',e.budgetId).eq('contactId',id)).collect();
      for(const reply of replies){
        r.receipts++;if(reply.file)r.archived++;if(reply.saved)r.receiptSaved++;if(reply.review)r.review++;
        const key=reply.source==='leadmagic'?String(reply.status):'other';
        r.providerOutcomes[key]=(r.providerOutcomes[key]??0)+1;
      }
    }
    r.unique=emails.size;
    return r;
  `);
}
function checkRates(){
  const rates=JSON.parse(env(ratesKey));
  guard(Object.entries(target).every(([k,v])=>rates[k]===v)&&!rates.zerobounce);
}
function classify(e){
  const text=String(e);
  for(const x of ['Could not find','ArgumentValidationError','Table','Unauthorized','Forbidden','Unauthenticated','Permission','validation','Scope or response','not found','schema','fetch failed','Invalid','not allowed']) if(text.toLowerCase().includes(x.toLowerCase()))return x;
  return 'other';
}
function rowsFor(a,rows,stamp){
  return run(`
    const org=${json(a.org)},list=${json(a.listId)},ids=${json(rows.map(r=>r.id))};
    const found=[];
    for(const id of ids){
      const c=await ctx.db.get(id);
      if(!c||c.organizationId!==org||!c.listIds.includes(list)||c.leadId||c.clientId||c.afterLookup||c.phones?.length||c.emails?.length||
        !c.kinds.includes('investor')||c.email?.state==='opted_out'||['lead','client','skip','not_interested','done'].includes(c.status))return null;
      const jobs=await ctx.db.query('outreachQueue').withIndex('by_contact',q=>q.eq('contactId',id)).collect();
      found.push({id,cells:c.enrichment,updated:c.updatedAt,jobs});
    }
    return found;
  `);
}
async function idle(){
  const state=await query('outreach:readiness',{});
  guard(!state.lookupQueue.waiting&&!state.lookupQueue.running&&!state.bulkDnc.screening&&state.freeDiscovery.exa&&
    state.passStatus.every(p=>p.inQueue===0&&p.state==='stopped')&&!state.emailChecker&&state.sources.leadmagic);
}
async function batch(a,before,docs,original,trace,out){
  await idle();
  const at=now();
  const staged=original.map(r=>{
    const wanted=prefix+sha(r.id).slice(0,20);
    const budget=before.budgets.find(b=>b.runKey===wanted);
    guard(budget&&same(budget.lookupSources,['leadmagic'])&&budget.usedMicros===0&&budget.capCents===cap);
    const email={status:'running',at,requestedBy:a.operator,budgetId:budget._id};
    if(r.cells.email.tregActivity)email.tregActivity=r.cells.email.tregActivity;
    return {...r,cells:{...r.cells,email}};
  });
  const start=rowsFor(a,original);
  guard(start?.every(({jobs,...row},i)=>!jobs.length&&same(row,original[i])));
  let launched=false;
  try{
    out.stage='prepare';
    for(const [i,row] of staged.entries())await setField(original[i],row.cells.email);
    const startedAt=Date.now();
    const jobs=staged.map(row=>({
      organizationId:a.org,contactId:row.id,listId:a.listId,fields:['email'],at,budgetId:row.cells.email.budgetId,
      notBefore:startedAt,startedAt,state:'active',discovery:true,unified:true,oceanClaimed:true
    }));
    out.stage='claim';
    await insert('outreachQueue',jobs);
    const after=rowsFor(a,staged);
    guard(after?.length===staged.length);
    const requests=after.map(({jobs:claimed,...row},i)=>{
      guard(same(row,staged[i])&&claimed.length===1);
      const {_id,_creationTime,...rest}=claimed[0];guard(same(rest,jobs[i]));
      return {id:row.id,queueId:_id,listId:a.listId,budgetId:rest.budgetId,alternate:a.alternate.has(row.id),limit:a.limit};
    });
    out.stage='authorize';
    for(const req of requests){
      const ctx=localContext(req);
      const current=await query('outreach:lookupCurrent',{queueId:req.queueId,contactId:req.id,listId:a.listId});
      const evidence=await query('waterfallDiscovery:context',{job:{queueId:req.queueId,contactId:req.id,listId:a.listId},fields:['email'],resolveWork:false});
      guard(current&&evidence?.identity);
    }
    launched=true;out.stage='execute';
    const settled=await Promise.allSettled(requests.map(req=>storage.run(req,async()=>{
      await trace._handler(localContext(req),{contactId:req.id,queueId:req.queueId,listId:req.listId,fields:['email'],discovery:true,unified:true});
    })));
    guard(settled.every(s=>s.status==='fulfilled'));
    out.completed+=requests.length;
  }finally{
    // An active claim has no scheduled worker. If preparation failed, return
    // exactly this wave's unchanged cells. Never undo an executed call.
    if(!launched){
      const rows=rowsFor(a,staged);
      for(const [i,{jobs,...c}] of (rows??[]).entries()){
        if(!same(c,staged[i])||jobs.length>1)continue;
        if(jobs.length){
          const job=jobs[0];
          if(job.at!==at||job.budgetId!==c.cells.email.budgetId||job.state!=='active'||job.contactId!==c.id)continue;
          await call('outreach:lookupDone',{queueId:job._id});
        }
        await setField(original[i],original[i].cells.email);
      }
    }
  }
}
function verifyScope(out,a){
  const sc=out.scope, n=a.prior.length;
  guard(Object.values(sc.checks).every(Boolean)&&!sc.wrongKind&&!sc.wrongCompany&&!sc.wrongLand&&!sc.queued&&
    sc.old===n+sc.role+1&&sc.misses===sc.old-1&&sc.domain===n&&sc.saved===1&&sc.eligible===n&&sc.distinct===n&&sc.unique===n&&
    sha(json([sc.count,n,sc.excluded,sc.cap,sc.spent]))===assertion&&
    sc.left>=n*cap*10000&&cap*10000<2*target.leadmagic&&a.keys.filter(k=>k.startsWith(prefix)).length===n);
}
function getSettings(){
  const keys=['TREG_TOKEN','TREG_API_KEY','TREG_TEAM_TOKEN'];
  const token=keys.map(k=>{try{return env(k)}catch{return ''}}).find(v=>v&&!/\s/.test(v));
  guard(token);
  process.env.TREG_TOKEN=token;
  process.env.LEADMAGIC_API_KEY=env('LEADMAGIC_API_KEY');
  process.env.OUTREACH_SIMULATE='off';
  process.env.OUTREACH_FREE_DISCOVERY='on';
  guard(!process.env.LEADOCEAN_FREE_API_KEY&&!process.env.OUTREACH_EXA_STARTER_KEY&&!process.env.OUTREACH_FREE_EMAIL_ACCOUNTS&&
    !process.env.ZEROBOUNCE_API_KEY&&!process.env.ANTHROPIC_API_KEY);
}
async function main(){
  const out={stage:'start',count,coverage,classes,completed:0};
  let a,created=false;
  try{
    start();client.setAdminAuth(deployment);
    out.stage='checks';ready(out);checkRates();await idle();
    out.stage='scope';a=preflight(out);verifyScope(out,a);
    const n=a.prior.length;
    const first=a.prior.filter(r=>a.records.find(b=>b.id===r.id)?.next.startsWith(prefix));
    const untouched=a.prior.filter(r=>!first.includes(r));
    const stamp=sha(json([first.length,untouched.length]));
    guard(stamp==='02d6e7b63835ccb6bd8c452eba73b83100c5af80bb9c94fafe03f27e1892eb6c'&&first.length===out.scope.processed&&first.every((r,i)=>r===a.prior[i]));
    guard(a.prior.every(r=>a.keys.includes(prefix+sha(r.id).slice(0,20))));
    const split=first.length/2;
    const interrupted=first.slice(split);
    const todo=[...untouched,...interrupted];
    a.alternate=new Set(interrupted.map(r=>r.id));
    a.limit=todo.length;
    out.pending={untouched:untouched.length,alternate:interrupted.length};
    out.stage='credits';out.before=await checkBalance();
    guard(out.before.http===200&&!out.before.frozen&&out.before.available>=n);
    out.stage='readiness';
    const docs=plans(a);guard(docs.length===n&&new Set(docs.map(d=>d.runKey)).size===n);
    const before=current(a);
    checkRows(a,before,a.prior,docs);
    out.pace=pace();
    if(process.env.GITHUB_RUN_ATTEMPT==='1'){
      out.stage='staged';
      return;
    }
    // Only the scheduled second invocation may touch the existing budgets.
    guard(process.env.GITHUB_RUN_ATTEMPT==='2'&&Date.now()>=1798012148783&&out.pace.remaining===0);
    out.stage='worker';
    getSettings();
    // Narrow just the search callback in an ephemeral checkout. No app deployment.
    globalThis.selectPublicRetry=selectSearch;
    const original=readFileSync('convex/skipTrace.ts','utf8');
    const hook='const search = lookupSearch(ctx, direct);';
    const strict='await publicSearch(ctx, query, () => { limited = true; });';
    guard(original.split(hook).length===2&&original.split(strict).length===2);
    const restricted=original.replace(hook,'const search = globalThis.selectPublicRetry(lookupSearch(ctx, direct));')
      .replace(strict,'await publicSearch(ctx, query, () => { limited = true; }, true);');
    require('node:fs').writeFileSync('convex/scopedEmailWorker.ts',restricted,{flag:'wx'});
    const {trace}=await import('../apps/web/convex/scopedEmailWorker.ts');
    guard(typeof trace._handler==='function');
    const holds=await query('outreach:creditHolds',{});
    guard(!holds.includes('leadmagic'));
    out.cooldown=await query('outreach:exaPaused',{});
    out.startPace=pace();guard(!out.cooldown&&!out.startPace.remaining);
    globalThis.fetch=fixedFetch;
    out.stage='continuation';
    checkRows(a,current(a),a.prior,docs);
    created=true;
    for(const row of todo){
      if(coverage.limited||coverage.skipped||await query('outreach:exaPaused',{})){
        out.deferred=todo.length-out.completed;break;
      }
      await batch(a,before,docs,[row],trace,out);
      out.stage='progress';
      out.result=report(a);
      const r=out.result;
      guard(!r.waiting&&!r.other&&!r.wallet&&!r.phones&&r.finished===first.length+Math.min(untouched.length,out.completed)&&r.units<=out.completed&&
        !count.denied&&!count.ctxDenied&&!classes.stopped&&r.receipts===r.units&&r.archived===r.receipts);
      if(out.completed%3===0||coverage.limited||coverage.errors)seal({...out,partial:true});
      if(coverage.errors||coverage.limited||coverage.skipped)break;
    }
    out.stage='readback';
    globalThis.fetch=http;
    out.result=report(a);out.after=await checkBalance();out.endPace=pace();ready(out);
    const r=out.result;
    guard(!r.waiting&&out.completed===todo.length&&coverage.responded===todo.length&&!coverage.limited&&!coverage.errors&&!coverage.skipped&&r.finished===n&&!r.unknown&&!r.other&&!r.wallet&&!r.phones&&r.booked<=a.limit*target.leadmagic&&r.units===requests.size&&r.units<=a.limit);
    guard(r.booked<=out.scope.left&&r.booked===r.units*target.leadmagic&&count.web<=a.limit&&
      out.after.http===200&&out.before.available-out.after.available<=r.units&&!r.failed);
    out.stage='done';
  }catch(e){
    out.failed=true;out.kind=classify(e);process.exitCode=1;
    if(a&&created){
      try{globalThis.fetch=http;out.result=report(a);out.after=await checkBalance();out.endPace=pace();ready(out)}catch{out.needsCheck=true}
    }
  }finally{seal(out)}
}
main().catch(()=>{process.exitCode=1});
