const {spawnSync} = require("node:child_process");
const {readFileSync} = require("node:fs");
const {createHash,createPublicKey,publicEncrypt} = require("node:crypto");
const recipient=createPublicKey({key:Buffer.from("MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA2UbZGGVCUduxuBJ/QYXAvd3AK+rMHzdBBhnDBtDElPYkeQuFB7r8VTudq46HUE7Nx8nQh7K9v4/q7p9JXiqazEmJjPSoJQccj2wCPBsHlfkPi+wn/ALK/VQVPzeYGhCFWIHomwtfjJS3f3laHVgGEmqW90NwXjSKBLM2iUhISNWERaIQndhy8wfwJhlnDEeqNWWr0JFapbv2Gm8mUgoDNAk02vOYXkYVUe6Df19iBV2sFqWmvVwt6v3OYBKqRhi5XjILJujCclq5veJBKkIIftyLp3ar5Unb5FzJaKt/UKe6RNGEO1wgxgvAyY0FhdY2I03/hXX5nVtUFhnqViKsq3wlqG1zfghwfz/Rq9x+Hc+bRLludwRclWxafDizZ+A24HVN08GvxPfDfbb82JutWc3QgRkwhVgtoZLpsooTGQ9rEpcY/dIXaTkV8h3lGUO5jvjImxSWx32RkG0qABSS2whPnYAcmDDd2zeYqFqLvaI6cDdqDVU3Z+O/25XXATprAgMBAAE=","base64"),type:"spki",format:"der"});
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,"|");
if (!/^(?:dev|prod):basic-owl-573\|.+$/.test(key)) throw Error('Deployment mismatch');
function cli(args) {
  const r=spawnSync("../../node_modules/.bin/convex",args,{encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0)throw Error((r.stderr??"").match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments/i)?.[0]||"CLI");
  return r.stdout.trim();
}
const setting=k=>cli(['env','get',k]);
const read=q=>JSON.parse(cli(['run','--inline-query',q]));
const sha=v=>createHash("sha256").update(v).digest("hex");
const actors=new Set(['cf4caaa22ba1306458be866f42c859b5d2ad3a378756a25401bb8be264478728', 'ed39a02de91306ee7db26113929bf631487fc0164d705281530eb9b6fbe1ab09']);
const json=JSON.stringify;
const report={};
let stage="init";
function ensure(test,reason){if(!test)throw Error(reason)}
const ready=()=>JSON.parse(cli(["run","outreach:readiness"]));
function seal(label,x){
  const data=Buffer.from(json(x));
  for(let i=0;i<data.length;i+=270)console.log(label+(i/270),publicEncrypt({key:recipient,oaepHash:"sha256"},data.subarray(i,i+270)).toString("base64"));
}

function precondition(){
  const env=process.env,ev=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  const age=Date.now()-Date.parse(ev.head_commit.timestamp);
  ensure(env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_ACTOR==='Cymoe'&&env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    env.GITHUB_REF==='refs/heads/ops/provider-guard-c76a'&&env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===env.GITHUB_SHA&&age>=-60000&&age<900000&&Date.now()<1797960533000,'dispatch');
}
function checkStatus(){
  const c=ready();
  report.stopped=['general','individual','company'].every(x=>c.passStatus.some(p=>p.mode===x&&p.state==='stopped'&&p.inQueue===0))&&c.passStatus.every(p=>p.state==='stopped'&&p.inQueue===0);
  report.queue=c.lookupQueue;
  report.dnc=c.bulkDnc;
  report.connected=!!(c.sources.enformion&&c.sources.tracerfy);
  ensure(report.stopped&&report.connected&&!c.simulatedLookups&&!c.lookupQueue.running&&!c.lookupQueue.waiting&&c.bulkDnc.connected&&c.bulkDnc.priced&&!c.bulkDnc.screening&&!c.bulkDnc.creditHold&&c.bulkDnc.perNumberMicros===20000,'notReady');
}
function getRates(){
 const raw=setting("OUTREACH_PROVIDER_MAX_MICROS");
 const r=JSON.parse(raw||"{}");
 ensure(r&&typeof r==='object'&&!Array.isArray(r)&&Object.entries(r).every(([k,v])=>/^[a-z0-9-]+$/.test(k)&&Number.isSafeInteger(v)&&v>=0),'rates');
 ensure((r['tracerfy-dnc']??20000)===20000&&(r.tracerfy??100000)===100000&&
   [0,250000].includes(r.enformion??0)&&Object.keys(r).every(k=>['enformion','tracerfy-dnc','tracerfy','opensosdata'].includes(k)||r[k]===0),'rates');
 return r;
}
function inventory(){
  const id=setting("OUTREACH_LEADOCEAN_LIST_ID");
  ensure(sha(id)==="e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1","scope");
  const budgets=read(`
    const l=await ctx.db.get(${json(id)});
    if(!l||l.archivedAt||l.filling||l.removing||!l.definition.companyOwned||l.definition.who!=='investor')return [];
    const entries=await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq('organizationId',l.organizationId).eq('listId',l._id)).collect();
    return entries.map(e=>({id:e._id,ref:e.runKey}));
  `);
  const match=hash=>budgets.find(b=>sha(b.ref)===hash)?.id;
  const start=match("69a319c0cb0e5dde74d29730884aed3fbaca382dabc9dbaca5bc861683f6c372"),last=match("9fceff7bc66d07fb406b90c7d19100821620240c8c61f614c231a1a608218b4e");
  ensure(start&&last,'history');
  const ts=require("typescript");
  const code=readFileSync("convex/outreach.ts","utf8");
  function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);if(i<0||j<i)throw Error("scope");return code.slice(i,j)}
  const helpers=ts.transpileModule((part("const LOCKED:","/**\n * Whether the contact")+part("const NAME_FILLER","/** The county an owner")).replaceAll("export ",""),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true}}).outputText;

  const t=read(helpers+`
    const isSampleRun=c=>Boolean(c.note?.startsWith("Sample"));
    const listId=${json(id)},l=await ctx.db.get(listId),organizationId=l.organizationId;
    const user=await ctx.db.get(l.createdBy),member=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",organizationId).eq("userId",user._id)).first();
    const org=await ctx.db.get(organizationId);
    if(!org?.isActive||org.isSample||!user||(member?.role!=="owner"&&user.role!=="super_admin"))return {badOrg:true};
    const orig=await ctx.db.get(${json(start)}),prior=await ctx.db.get(${json(last)});
    if(prior.requestedBy!==user._id||prior.listId!==l._id||orig.listId!==l._id||orig.organizationId!==organizationId||prior.organizationId!==organizationId)return {badOrg:true};
    const entries=await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',organizationId).eq('listId',l._id)).collect();
    const booked=entries.filter(b=>b._creationTime>=orig._creationTime).reduce((n,b)=>n+b.usedMicros,0);
    const members=await ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',listId)).collect();
    const known=await knownOf(ctx,organizationId),ids=[],all=[],stat={};
    if(members.length!==l.rowCount||new Set(members.map(m=>m.contactId)).size!==members.length)return {badList:true};
    if(await ctx.db.query("outreachDncBatches").withIndex("by_organization",q=>q.eq("organizationId",organizationId)).first())return {busy:true};
    const add=k=>stat[k]=(stat[k]??0)+1;
    for(const m of members){
      const c=await ctx.db.get(m.contactId);
      if(!c||m.organizationId!==organizationId||c.organizationId!==organizationId||!c.listIds.includes(listId))return {badMember:true};
      const e=cellsOf(c);
      if(isSampleRun(c)||c.afterLookup||Object.values(e).some(f=>f?.simulated||f?.status==="running"))return {busy:true};
      if(e.email.status==='failed'||e.phone.status==='failed')add('listFailed');
      if(c.person?.name&&!c.phones?.length&&!c.emails?.length)add('namedGap');
      if(e.email.budgetId!==prior._id&&e.phone.budgetId!==prior._id)continue;
      all.push(c._id);
      if(c.phones?.length||c.emails?.length){add('found');continue;}
      for(const k of ['phone','email']){
        const f=e[k];
        add(k+'-'+f.status);
        if(f.budgetId!==prior._id)add('wrongBudget');
        if(f.tries?.some(x=>x.source==='tracerfy'&&x.outcome==='miss'))add(k+'Miss');
        if(f.tries?.some(x=>x.source==='enformion'&&/confirmed maximum price/.test(x.note||'')))add(k+'Rate');
      }
      const h=await ctx.db.query('outreachFreeCandidates').withIndex('by_contact',q=>q.eq('contactId',c._id)).unique();
      if(h?.pending)add('pending');
      if(!c.person?.name||!c.company||h?.phone||c.leadId||c.clientId||knownFor(c,known)||c.email?.state==='opted_out'||c.kinds.includes('realtor')||
         ['lead','client','skip','not_interested','done'].includes(c.status)||
         await ctx.db.query('outreachQueue').withIndex('by_contact',q=>q.eq('contactId',c._id)).first()||
         await ctx.db.query('outreachDncRetries').withIndex('by_contact',q=>q.eq('contactId',c._id)).first()){add('exclude');continue;}
      ids.push(c._id);
    }
    return {organizationId,userId:user._id,operator:user.name?.trim().toLowerCase(),listId,ids,all,wallet:org.walletBalanceCents,
        totals:{stat,booked,prior:prior.usedMicros,total:members.length,cap:orig.capCents,count:ids.length}};
  `);
  ensure(t.totals&&actors.has(sha(t.operator))&&sha(t.all.sort().join('|'))==='7583502e58ecb7d21295de4a05530e33b89b0bf19411f64d0eeee57b73f7d70f','scope');
  report.inventory=t.totals;
  report.fingerprint=sha(t.ids.sort().join('|'));
  return t;
}

try{
 stage='dispatch';precondition();
 stage='check';checkStatus();
 stage='scope';inventory();
 stage='pricing';
 const rates=getRates();
 const next=json({...rates,enformion:250000});
 report.changed=false;
 if(rates.enformion!==250000){
  checkStatus();
  ensure(json(getRates())===json(rates),'concurrent');
  cli(['env','set','OUTREACH_PROVIDER_MAX_MICROS',next]);
  report.changed=true;
 }
 stage='verify';
 ensure(json(getRates())===next,'readback');
 report.micros=250000;
 checkStatus();stage='complete';
}catch(e){report.failed=true;process.exitCode=1;}
finally{seal('RPT',{stage,...report});}
