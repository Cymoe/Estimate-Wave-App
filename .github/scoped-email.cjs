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
      if(cells.email.status!=='none'||cells.phone.status!=='none'||!last||cells.email.budgetId!==last._id||cells.phone.budgetId!==last._id||c.properties<2||Object.values(cells).some(v=>v?.simulated||v?.status==='running'))return {bad:true};
      if(!c.enrichment||c.unlock?.status==='pending')return {bad:true};
      prior.push({id:c._id,cells:c.enrichment,updated:c.updatedAt});
      add('clean');
      subjects.push([c._id,c.company,p,c.updatedAt]);
      const who=(n.first+' '+n.last).toLowerCase();
      people.add(who);dupe.add(who+'|'+c.company.toLowerCase().trim());
    }
    return {prior,subjects,org:organizationId,operator:l.createdBy,owner:last.requestedBy,keys:budgets.map(b=>b.runKey),total:members.length,totals,unique:dupe.size,distinctNames:people.size,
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
function cohort(out) {
  const id=env('OUTREACH_LEADOCEAN_LIST_ID');
  guard(sha(id)==='e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1');
  const a=run(inventory(id));
  guard(!a.bad&&a.owner===a.operator&&a.keys.length===a.budgets.length);
  const anchor=a.keys.findIndex(k=>sha(k)==='69a319c0cb0e5dde74d29730884aed3fbaca382dabc9dbaca5bc861683f6c372');
  guard(anchor>=0&&sha(a.keys.at(-1))==='502d0b4a566aaba4aaaa1a2e19cc531cd19577449032433ad8dbf1e4d4f37941');
  const scope=a.budgets.slice(anchor);
  const left=scope[0][0]*10000-scope.reduce((v,b)=>v+b[1],0);
  const N=a.subjects.length;
  out.scope={N,distinct:a.distinctNames,land:a.totals.landProtected,gaps:a.totals.gap,left,cap:scope[0][0],digest:sha(json(a.subjects.sort()))};
  guard(a.unique===N&&a.distinctNames===N&&!a.totals.emailAttempted&&N===a.totals.gap-a.totals.landProtected&&sha(json([N,scope[0][0],left]))==='91270793a89015300b42cbd9d9552460b19325c53feebf4f8cfc5dce6c1cd211'&&
    left>=N*target.leadmagic);
  return {...a,listId:id};
}
function start() {
  const ev=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/email-lookup-3dc1'&&
    process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<1200000);
}
const {ConvexHttpClient}=require("convex/browser");
const {makeFunctionReference}=require("convex/server");
const client=new ConvexHttpClient('https://basic-owl-573.convex.cloud',{logger:false});
const fingerprint='f3cb1e77be0ef6b8ea359e1fdaaf9add5253bcef695b023b7e9f20c7dfa4151f';
const prefix='approved-email-'+fingerprint.slice(0,16)+'-';
const now=()=>new Date().toISOString();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const call=(name,args)=>client.mutation(makeFunctionReference(name),args);
const same=(a,b)=>require('node:util').isDeepStrictEqual(a,b);
const cap=Math.ceil(target.leadmagic/10000);
async function insert(table,documents) {
  guard(['outreachBudgets','outreachQueue'].includes(table)&&documents.length>0);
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
  guard(before&&before.budgets.length===docs.length&&before.keys.length===a.keys.length+docs.length&&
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
    const emails=new Set();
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
      const addresses=(c.emails??[]).filter(x=>x.source==='leadmagic'&&x.verified&&x.email.trim());
      if(addresses.length)r.verified++;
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
async function main(){
  const out={stage:'start'};
  let a,staged,dispatched=false;
  try{
    start();
    client.setAdminAuth(deployment);
    out.stage='idle';ready(out);checkRates();
    out.stage='scope';a=cohort(out);
    const n=a.prior.length;
    guard(out.scope.digest===fingerprint && n===out.scope.N && a.keys.every(k=>!k.startsWith(prefix)) &&
      n*cap*10000<=out.scope.left && cap*10000<2*target.leadmagic);
    out.stage='balance';out.before=await checkBalance();
    guard(out.before.http===200&&!out.before.frozen&&out.before.available>=n);
    out.stage='budget';
    const docs=plans(a);
    guard(new Set(docs.map(x=>x.runKey)).size===n);
    await insert('outreachBudgets',docs);
    const before=current(a);
    checkRows(a,before,a.prior,docs);
    const at=now();
    staged=a.prior.map((r,i)=>{
      const budgetId=before.budgets.find(b=>b.runKey===docs[i].runKey)._id;
      const email={status:'running',at,requestedBy:a.operator,budgetId};
      if(r.cells.email.tregActivity)email.tregActivity=r.cells.email.tregActivity;
      return {...r,cells:{...r.cells,email}};
    });
    out.stage='prepare';
    for(const [i,r] of staged.entries())await setField(a.prior[i],r.cells.email);
    out.stage='verify';
    ready(out);checkRates();checkRows(a,current(a),staged,docs);
    const rows=staged.map((r,i)=>({organizationId:a.org,listId:a.listId,contactId:r.id,
      budgetId:r.cells.email.budgetId,at,fields:['email'],state:'queued',notBefore:Date.now()+i*400,
      discovery:false,unified:false,attempt:3}));
    out.stage='submit';
    dispatched=true;
    await insert('outreachQueue',rows);
    out.stage='execute';
    for(let i=0;i<36;i++){
      await call('outreach:pump',{});
      await delay(1900);
      out.result=report(a);
      if(out.result.waiting===0)break;
    }
    out.stage='readback';
    out.after=await checkBalance();
    ready(out);
    const r=out.result;
    guard(!r.waiting&&r.finished===n&&!r.unknown&&!r.other&&!r.wallet&&!r.phones&&r.booked<=n*target.leadmagic&&r.units<=n);
    out.stage='done';
  }catch(e){
    out.failed=true;
    out.kind=classify(e);
    process.exitCode=1;
    if(a&&staged&&!dispatched){
      try{
        const b=current(a);
        let restored=0;
        for(const [i,r] of a.prior.entries()){
          const c=b.contacts[i];
          if(!c.changed&&c.id===r.id&&same(c.cells,staged[i].cells)&&c.updated===r.updated){
            await setField(r,r.cells.email);
            restored++;
          }
        }
        out.restored=restored;
      }catch{out.needsCheck=true}
    }
    if(a&&dispatched){
      try{out.result=report(a);out.after=await checkBalance()}catch{out.needsCheck=true}
    }
  }finally{seal(out)}
}
function classify(e){
  const text=String(e);
  for(const x of ['Could not find','ArgumentValidationError','Table','Unauthorized','Forbidden','Unauthenticated','Permission','validation','Scope or response','not found','schema','fetch failed','Invalid','not allowed']) if(text.toLowerCase().includes(x.toLowerCase()))return x;
  return 'other';
}
main().catch(()=>{process.exitCode=1});
