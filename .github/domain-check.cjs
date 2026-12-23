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
      const previous=prev.find(b=>b._id===cells.email.budgetId);
      const tr=cells.email.tries?.filter(t=>t.source==='leadmagic')??[];
      const skipped=tr.length===1&&tr[0].outcome==='skipped';
      const domain=skipped&&tr[0].note==='No confirmed business website for this person';
      const role=skipped&&tr[0].note==='Confirm the decision maker’s full name and role first';
      if(previous){
        if(!record||record.saved||record.review||record.emails!==0||!gap||cells.email.status!=='none'||cells.phone.budgetId!==last._id||(!domain&&!role))return {bad:true,reason:'association'};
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
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/domain-eligibility-b54d'&&
    process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<1200000);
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
  const matches=a.records.every(r=>r.key===old+sha(r.id).slice(0,20)&&(r.saved?!r.next:r.next===prior+sha(r.id).slice(0,20)))&&new Set(a.records.map(r=>r.id)).size===a.records.length;
  const fingerprint=sha(json(a.subjects.sort()));
  const checks={admin:a.admin,unlocked:a.unlocked,listOk:a.listOk,owner:a.owner===a.operator,matches,
    onlyOld:k.length===recent+1+a.records.length+a.totals.previous&&new Set(k).size===k.length&&k.slice(recent+1).every((key,i)=>key.startsWith(i<a.records.length?old:prior)),
    exhaustive:a.prior.length===a.totals.domain&&a.totals.domain+a.totals.role===a.totals.previous&&a.totals.previous===a.totals.oldMiss&&a.totals.oldMiss===a.totals.gap-a.totals.landProtected};
  const t=a.totals;
  out.scope={checks,role:t.role,domain:t.domain,count:a.total,old:a.records.length,saved:t.confirmedOld,misses:t.oldMiss,eligible:a.prior.length,distinct:a.distinctNames,unique:a.unique,excluded:t.landProtected,gap:t.gap,wrongKind:t.wrongKind,wrongLand:t.wrongLand,wrongCompany:t.wrongCompany,queued:t.queued,withEmail:t.withEmail,verified:t.verified,withPhone:t.withPhone,withBoth:t.withBoth,cap,spent,left,fingerprint};
  guard(!!checks.matches&&checks.onlyOld&&!t.wrongLand&&checks.exhaustive);
  return {...a,listId:id};
}

function pace(){
  return run("const row=await ctx.db.query('sourcePace').withIndex('by_source',q=>q.eq('source','exa-keyless')).unique();const until=row?.nextAt||0;return {until,now:Date.now(),remaining:Math.max(0,until-Date.now())};");
}
async function main(){
  const out={stage:'start'};
  try{
    start();
    out.stage='ready';ready(out);
    const flags=JSON.parse(cli(['run','outreach:readiness']));
    out.free={exa:flags.freeDiscovery.exa,treg:flags.freeDiscovery.treg};out.starter=flags.starterSearch;
    out.stage='rates';const rates=JSON.parse(env(ratesKey));
    guard(rates.leadmagic===target.leadmagic&&!rates.zerobounce);
    out.stage='balance';out.before=await checkBalance();
    out.stage='scope';out.pace=pace();preflight(out);
    out.stage='done';
  }catch{out.failed=true;process.exitCode=1}
  finally{seal(out)}
}
main().catch(()=>{process.exitCode=1});
