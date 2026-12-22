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
    env.GITHUB_REF==='refs/heads/ops/observe-d8f3'&&env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===env.GITHUB_SHA&&age>=-60000&&age<900000&&Date.now()<1797960978000,'dispatch');
}

try{
 precondition();stage="check";
 const id=setting('OUTREACH_LEADOCEAN_LIST_ID');
 ensure(sha(id)==='e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1','scope');
 const budgets=read(`
   const l=await ctx.db.get(${json(id)}),listId=l._id,organizationId=l.organizationId;
   return (await ctx.db.query("outreachBudgets").withIndex("by_org_list",q=>q.eq("organizationId",organizationId).eq("listId",listId)).collect()).filter(b=>b.requestedBy===l.createdBy).map(b=>[b._id,b.runKey]);
 `);
 const bid=budgets.find(e=>sha(e[1])==='502d0b4a566aaba4aaaa1a2e19cc531cd19577449032433ad8dbf1e4d4f37941')?.[0];
 ensure(bid,'scope');
 const r=read(`
   const b=await ctx.db.get(${json(bid)}),listId=b.listId,organizationId=b.organizationId;
   const members=await ctx.db.query('outreachMembers').withIndex('by_list',q=>q.eq('listId',listId)).collect();
   const ids=[],summary={},both={},gaps={},reasons={};
   const inc=(x,k)=>x[k]=(x[k]||0)+1;
   for(const m of members) {
     const c=await ctx.db.get(m.contactId);
     if(m.organizationId!==organizationId||c.organizationId!==organizationId)return {bad:true};
     const clear=!!c.phones?.some(p=>p.dnc===false&&!p.litigator);
     const verified=!!c.emails?.some(e=>e.verified===true&&e.email.trim());
     const bucket=clear?(verified?'both':'phone'):(verified?'email':'neither');
     inc(both,bucket);
     if(c.enrichment?.phone?.budgetId!==b._id||c.enrichment?.email?.budgetId!==b._id)continue;
     ids.push(c._id);
     inc(summary,bucket);
     const rows=await ctx.db.query("outreachReceipts").withIndex("by_result",q=>q.eq("budgetId",b._id).eq('contactId',c._id)).collect();
     for(const row of rows) {
       if(row.organizationId!==organizationId||row.listId!==listId)return {bad:true};
       if(!row.review)continue;
       const cause=row.reason||'';
       const flag=/single matching person/.test(cause)?'identity':/another person/.test(cause)?'ambiguous':/No usable/.test(cause)?'no_contact':/not be read/.test(cause)?'unreadable':/without a person/.test(cause)?'no_person':/count is inconsistent/.test(cause)?'count_mismatch':/identifiers disagree/.test(cause)?'inconsistent_id':/required details/.test(cause)?'incomplete':!cause?'unspecified':'other';
       inc(reasons,row.source+'-'+flag+(row.saved?'-saved':'-unsaved'));
       if(row.saved)inc(gaps,row.source+'-saved-'+bucket);
       if(row.billed==='hit')inc(gaps,row.source+'-charged-'+bucket);
     }
   }
   return {ids,totals:{summary,both,gaps,reasons}};
 `);
 ensure(r.ids&&sha(r.ids.sort().join('|'))==='686ba9cf5c5921673d870daec12ef6271d386bcccb53764d844e74caacf7f303','scope');
 report.totals=r.totals;
 const c=ready();
 report.stopped=c.passStatus.every(p=>p.state==='stopped'&&!p.inQueue);
 report.queue=c.lookupQueue;stage='read';
}catch{process.exitCode=1}finally{seal("UPDATE99X",{stage,...report})}
