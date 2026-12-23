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
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/investor-email-reconcile-837b'&&
    process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<1200000);
}

const prefix='work-email-dae79cdd9650372b-';
async function review(ctx,listId,prefix){
  const list=await ctx.db.get(listId);
  if(!list?.definition.companyOwned||list.definition.who!=='investor'||list.definition.county!=='Midland')return null;
  const org=list.organizationId;
  const all=await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',org).eq('listId',listId)).collect();
  const selected=all.filter(b=>b.runKey.startsWith(prefix));
  const pace=await ctx.db.query('sourcePace').withIndex('by_source',q=>q.eq('source','exa-keyless')).unique();
  const next=pace?.nextAt||0;
  const limited=next>Date.now()+46000;
  const point=limited?next-3600000:0;
  const sums={};
  function add(key,n=1){sums[key]=(sums[key]||0)+n}
  const members=await ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',listId)).collect();
  const ids=new Set();
  const sent=new Set();
  for(const m of members){
    const c=await ctx.db.get(m.contactId);
    if(m.organizationId!==org||c?.organizationId!==org||!c.listIds.includes(listId))return null;
    const cell=c.enrichment?.email;
    if(c.emails?.length)add('email');
    if(c.emails?.some(e=>e.verified===true&&e.email.trim()))add('verified');
    if(c.phones?.length)add('phone');
    const b=selected.find(b=>b._id===cell?.budgetId);
    if(!b)continue;
    if(ids.has(b._id)||b.requestedBy!==list.createdBy||b.lookupSources.join()!=='leadmagic')return null;
    ids.add(b._id);
    add('used',b.usedMicros);add('wallet',b.walletCents);add('blocked',b.blocked);
    const at=Date.parse(cell.at);
    if(cell.status==='none')add('none');
    const l=cell.tries?.find(t=>t.source==='leadmagic');
    const role=l?.note?.startsWith('Confirm the decision');
    const domain=l?.note?.startsWith('No confirmed business');
    if(role)add('role');if(domain)add('domain');
    if(cell.tries?.some(t=>t.source==='linked'))add('linked');
    if(cell.tries?.some(t=>t.outcome==='error'))add('withError');
    if(!!c.phones?.length||!!c.emails?.length)add('contactAdded');
    if(limited&&point>=b._creationTime&&point<=at+1000)add('window');
    if(limited&&domain)add(at<point?'completedBefore':'completedDuring');
    sent.add(b._id);
  }
  return {sums,number:selected.length,linked:ids.size,limited,next:limited?next:null,
    total:members.length,allowances:all.map(b=>[b.runKey,b.usedMicros,b.capCents])};
}
function main(){
  const out={};
  try{
    start();ready(out);
    const id=env('OUTREACH_LEADOCEAN_LIST_ID');
    guard(sha(id)==='e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1');
    const {allowances,...metrics}=run('return await ('+review.toString()+')(ctx,'+json(id)+','+json(prefix)+');');
    const anchor=allowances.findIndex(k=>sha(k[0])==='69a319c0cb0e5dde74d29730884aed3fbaca382dabc9dbaca5bc861683f6c372');
    guard(anchor>=0);
    out.actual=metrics;
    out.cap=allowances[anchor][2];
    out.used=allowances.slice(anchor).reduce((sum,b)=>sum+b[1],0);
    out.ok=metrics.linked===metrics.number&&!!metrics.number;
  }catch{out.failed=true;process.exitCode=1}
  finally{seal(out)}
}
main();
