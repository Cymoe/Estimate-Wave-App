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
    const last=budgets.at(-1);
    const paused=await pausedOwners(ctx,organizationId),known=await knownOf(ctx,organizationId);
    const land=new Set(),seen=new Set();
    for await(const p of ctx.db.query('outreachFreePasses').withIndex('by_org',q=>q.eq('organizationId',organizationId)).order('desc')){
      if(p.companyListId||seen.has(!!p.automatic))continue;
      seen.add(!!p.automatic);
      if(p.state!=='done')for(const cid of passOwners(p))land.add(cid);
    }
    const totals={},dupe=new Set(),people=new Set();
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
      add('clean');
      const who=(n.first+' '+n.last).toLowerCase();
      people.add(who);dupe.add(who+'|'+c.company.toLowerCase().trim());
    }
    return {total:members.length,totals,unique:dupe.size,distinctNames:people.size,
      budgets:budgets.slice(-12).map(b=>[b.capCents,b.usedMicros,b.providers.map(p=>[p.source,p.units,p.usedMicros])])};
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
  const a=await r.json(), report={http:r.status};
  for(const field of ['credits','remaining_credits','credits_remaining','credit_balance','balance','monthly_credits','credits_per_month','credits_consumed','total_credits','included_credits','credits_used']) {
    if(typeof a[field]==='number'&&Number.isFinite(a[field]))report[field]=a[field];
  }
  return report;
}
async function main(){
  const out={};
  const ev=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/source-read-c8b7'&&
    process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<1200000);
  const flags=JSON.parse(cli(['run','outreach:readiness']));
  out.connected=[flags.sources.leadmagic,flags.sources['leadmagic-mobile']];
  out.passes=flags.passStatus.map(p=>[p.mode,p.state,p.total,p.inQueue,p.screened,p.submitted]);
  out.screening=[flags.bulkDnc.screening,flags.bulkDnc.perNumberMicros];
  try{
    const rates=JSON.parse(env('OUTREACH_PROVIDER_MAX_MICROS'));
    out.limits=['leadmagic','leadmagic-mobile'].map(k=>Number.isSafeInteger(rates[k])?rates[k]:null);
  }catch{out.limits=null}
  try{
    const id=env('OUTREACH_LEADOCEAN_LIST_ID');
    guard(/^[a-z0-9]+$/.test(id));
    out.scope=run(inventory(id));
  }catch{out.scope='unavailable'}
  try{out.balance=out.connected.every(Boolean)?await checkBalance():{missing:true}}catch{out.balance='unavailable'}
  seal(out);
}
main().catch(()=>{console.error('Check unavailable');process.exitCode=1});
