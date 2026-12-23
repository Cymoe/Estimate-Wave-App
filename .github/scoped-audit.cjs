const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createPublicKey, publicEncrypt, randomBytes, createCipheriv } = require('node:crypto');
const ts = require('typescript');
const recipient = createPublicKey({key:Buffer.from('MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAlC/sARSbUa0s17s8K85P0QJ+JNGz4H5dTIpzvrLML45sdLaiGYrqjNNDHn5POgE2QvBto/pUPyjAk4tCyD2K0DfH9NeP/2XIpUZjzdl2v1VIBnfY4idUCylLi04etAEFtVIM8/KfM7jbbc3HV9O1vu5RzLtvioXSWUnolRLg/H3LS4bRCpiu9bcyeMMTjcyUKJXxkEh0UP1K87ul2UvG7CX6/YhFYfQEEIWSanmiPJT9sUpxzXwODN8gwgGzrc0R41c2Ne06xvoaax4IiaTG2Lt09krCH5wpy3FqLlQvzOMgvGyVAPjxCiwMEiEx9g065W/MeccCUZKARBZu4/luSsDaEc7lrcj9/8kVNa8o9YWVx693Jhkv4nfnhjTQvKfRnGyzjfo2A/W2byMgmwUWtDc97bKewWYcofuzfiyonkz9GzLdqisCRa78laUL7b9Rr5/9mTIl9mvg8xdWNDG3+LtEC/ClKfLbkI7KMbmP89wVT0W9laJVs6ITuO8s0WtXAgMBAAE=','base64'),type:'spki',format:'der'});
const deployment = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
const json = JSON.stringify;
function guard(ok) { if (!ok) throw Error('Scope or response mismatch'); }
let diagnostic;
function cli(args) {
  const r = spawnSync('../../node_modules/.bin/convex',args,{
    timeout:55000,encoding:'utf8',maxBuffer:2**21,env:{...process.env,CONVEX_DEPLOY_KEY:deployment},
  });
  if(r.status!==0){diagnostic=['storage','not defined','not a function','MAILBOX_KEY','decrypt','TextDecoder','crypto','denied','unexpected','timeout','bundle','syntax','missing','cannot read','undefined','query too','limit','too many','validator','invalid'].filter(s=>String(r.stderr).toLowerCase().includes(s.toLowerCase()));throw Error();}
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
function start() {
  const ev=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/email-review-a712'&&
    process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.GITHUB_ACTOR==='Cymoe'&&process.env.GITHUB_REPOSITORY==='Cymoe/Estimate-Wave-App'&&
    process.env.GITHUB_EVENT_NAME==='push'&&ev.created&&ev.after===process.env.GITHUB_SHA&&Math.abs(Date.now()-Date.parse(ev.head_commit.timestamp))<1200000);
}

const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
const prefix='approved-email-f3cb1e77be0ef6b8-';
const compile=src=>ts.transpileModule(src.replaceAll('export ',''),{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,removeComments:true
}}).outputText;
function localCode() {
  const lib=readFileSync('convex/lib/skipTrace.ts','utf8');
  const adapter=section(lib,'export function splitName(', 'const digits =')+
    section(lib,'const str =','/**\n * BatchData')+
    section(lib,'export function leadMagic(', '/** Mailboxes anyone');
  const secret=readFileSync('convex/lib/secretBox.ts','utf8');
  return compile(secret+'\n'+adapter.replace('fetchFn: Fetch = fetch','fetchFn: Fetch').replace('https://api.leadmagic.io/v1','offline'));
}
async function select(ctx,listId,prefix) {
  const l=await ctx.db.get(listId);
  if(!l || l.archivedAt || !l.definition.companyOwned || l.definition.who!=='investor')return null;
  const organizationId=l.organizationId;
  const budgets=(await ctx.db.query('outreachBudgets').withIndex('by_org_list',q=>q.eq('organizationId',organizationId).eq('listId',listId)).collect()).filter(b=>b.runKey.startsWith(prefix));
  const out=[];
  for(const b of budgets){
    if (b.requestedBy!==l.createdBy || b.lookupSources?.length!==1 || b.lookupSources[0]!=='leadmagic')return null;
    const receipts=await ctx.db.query('outreachReceipts').withIndex('by_result',q=>q.eq('budgetId',b._id)).collect();
    if(receipts.length!==1)return null;
    const r=receipts[0];
    if(r.source!=='leadmagic' || r.listId!==listId || r.organizationId!==organizationId || !r.file)return null;
    out.push({ref:r._id,contact:r.contactId,file:r.file,key:b.runKey,url:await ctx.storage?.getUrl(r.file)});
  }
  return out;
}
// This function runs inside a Convex read-only query. Only numeric counters
// indexed by controlled categories leave the database. No response text.
async function summarize(ctx,listId,items,openBox,adapter) {
  const list=await ctx.db.get(listId),org=list.organizationId;
  const norm=s=>String(s??'').trim().toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const compact=s=>norm(s).replace(/ /g,'');
  const tokens=s=>norm(s).split(' ').filter(Boolean);
  const present=v=>typeof v==='string' ? !!v.trim() : Array.isArray(v)?v.length>0:v!=null;
  const report={};
  for(const {ref,file,box} of items){
    const r=await ctx.db.get(ref);
    if(r.organizationId!==org || r.listId!==listId || r.source!=='leadmagic' || r.file!==file)throw Error();
    const p=JSON.parse(await openBox(box));
    if(p.contactId!==r.contactId || p.queueId!==r.queueId || p.source!==r.source || p.status!==r.status)throw Error();
    const c=await ctx.db.get(p.contactId);
    if(c.organizationId!==org || !c.listIds.includes(listId))throw Error();
    const input=p.input, who=input.person, company=input.company;
    let sent;
    const result=await adapter('offline',async (_url,init)=>{
      sent=JSON.parse(init.body);
      return {ok:p.status>=200&&p.status<300,status:p.status,json:async()=>JSON.parse(p.body)};
    },'offline').trace(input);
    if(!sent)throw Error();
    const b=JSON.parse(p.body);
    const addr=typeof b.email==='string'&&b.email.trim().includes('@');
    const accepted=result.emails?.[0]?.email;
    const group=addr?'address':'blank';
    const g=report[group]??={};
    const count=(k,n=1)=>g[k]=(g[k]??0)+n;
    const flag=(k,v)=>{if(v)count(k)};
    const choice=(key,v,a)=>count(key+'_'+(v==null?'missing':a.includes(v)?v:'other'));
    count('total'); count('http_'+p.status);
    choice('status',norm(b.status),['valid','not found','notfound','found','invalid','unknown','catch all','unverified','no email','no match','not valid','unverifiable','email not found','domain not found','error','risky','no result','no results']);
    const allowed=new Set(('a an the is was were has have be been on with and or email emails address addresses mailbox could couldt couldnt couldn t can cannot not no none any found find for provided given this that person contact at in requested from company companies name first last domain domains valid verified verify confidently confirmed confirm to unable match matched matching details data information profile result results returned deliverable work business professional personal different another related unrelated employer employment individual invalid available you your we did didn do don it our try please again there searched search records record mx server mail deliverability associated multiple possible existence exist successfully public database current currently status confidence high low enough detected resolved resolve failure failed error using based only but does exist s exact other than without of locate located on file input criteria credits consumed charged possible checked quality reason candidate candidates accurate catch all pattern website linked to linkedIn linkedin missing unknown parameters also alternate alternative mismatch credit free used use set true false allow validation validated get new company_name requested_domain allow_domain_mismatch').toLowerCase().split(' '));
    const msg=tokens(b.message).slice(0,45).map(x=>allowed.has(x)?x:'_').join(' ');
    count('message_'+(msg||'absent'));
    count('email_'+(b.email===null?'null':!('email' in b)?'omitted':addr?'value':b.email===''?'empty':'other'));
    flag('addressAnywhere',/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(p.body));
    flag('adapterAccepted',!!accepted); flag('saved',r.saved); flag('review',r.review);
    flag('sameVerifiedAddress',accepted&&c.emails?.some(e=>e.source==='leadmagic'&&e.verified&&e.email.trim().toLowerCase()===accepted.toLowerCase()));
    flag('candidates',r.candidateEmails>0);flag('currentCompanySame',norm(c.company)===norm(company));
    flag('currentPersonSame',norm(c.person?.name)===norm(who.name));
    flag('storedMiss',c.enrichment?.email?.status==='none');
    flag('noCharge',b.credits_consumed===0); flag('hasCostField',b.credits_consumed!=null);
    count('credits',Number(b.credits_consumed)||0);
    for(const k of ['domain_mismatch','employment_verified','has_mx'])choice(k,b[k],[true,false]);
    for(const k of ['first_name','last_name','domain','requested_domain','mx_record','mx_provider','mx_records_full','company_name','company_profile_url','company_profile_id','company_type','company_industry','company_size','company_founded','company_location','profile_url','error','data','results','emails']) {
      flag('field_'+k,present(b[k]));flag('null_'+k,b[k]===null);
    }
    const domain=typeof b.domain==='string' && /^[\w.-]+\.[a-z]{2,}$/i.test(b.domain.trim()) && b.domain.trim().toLowerCase();
    const hasMx=b.has_mx===true||!!(b.mx_record||b.mx_provider||b.mx_records_full?.length);
    const knownCompany=!!(b.company_profile_url||b.company_profile_id||b.company_location||b.company_size||b.company_industry);
    count('reply_'+(domain?'domain':'noDomain')+'_'+(hasMx?'mxSignal':'noMxSignal')+'_'+(knownCompany?'profile':'noProfile'));
    flag('nameEcho',norm(b.first_name)===norm(sent.first_name)&&norm(b.last_name)===norm(sent.last_name));
    flag('sameCompany',compact(b.company_name)===compact(company));
    flag('companyHasWordInCommon',tokens(b.company_name).some(x=>x.length>=4&&tokens(company).includes(x)));
    flag('domainContainsCompanyWord',domain&&tokens(company).some(s=>s.length>=4&&compact(domain.split('.')[0]).includes(s)));
    flag('emailOnDomain',domain&&addr&&b.email.toLowerCase().endsWith('@'+domain));
    flag('emailLooksNamed',addr&&[sent.first_name,sent.last_name].some(x=>compact(x).length>=3&&compact(b.email.split('@')[0]).includes(compact(x))));
    flag('companyTX',/\b(texas|tx)\b/i.test(JSON.stringify(b.company_location)));
    flag('companyLocal',/\b(midland|odessa)\b/i.test(JSON.stringify(b.company_location)));
    flag('realtyIndustry',/real estate|property|rental|investment|construction/i.test(b.company_industry));
    flag('onlyNameCompany',Object.keys(sent).sort().join(',')==='company_name,first_name,last_name'&&sent.company_name===company);
    flag('companyLLC',/\bl\.?\s*l\.?\s*c\b/i.test(company));
    flag('companyEntitySuffix',/\b(llc|lp|llp|pllc|inc|ltd|corp|corporation|l l c|l p|limited|trust|company)\b/i.test(norm(company)));
    flag('companyPropertyWords',/\b(realty|propert(?:y|ies)|real estate|rentals?|invest(?:ments?|ors?)?|holdings?|land|homes?|capital|assets?|partners?|housing|ventures?|estates?)\b/i.test(company));
    flag('digitsInCompany',/\d/.test(company));flag('companySeries',/\b(series|ii|iii|iv|v|vi)\b/i.test(company));
    flag('personViaDifferent',who.via&&compact(who.via)!==compact(company));flag('brand',c.brand&&compact(c.brand)!==compact(company));
    flag('sourceConfirmation',who.confirmedBy?.length);flag('title',who.title);
    flag('management',/\b(manag\w*|member|owner|director|president|partner|ceo|principal)\b/i.test(who.title));
    flag('intermediary',/\b(agent|attorney|organizer|incorporator|trustee)\b/i.test(who.title));
    flag('officerAddress',who.address);flag('sentShortFirst',compact(sent.first_name).length<2);
    flag('sentShortLast',compact(sent.last_name).length<2);
    flag('commaName',who.name.includes(','));flag('middleOrSuffix',who.name.trim().split(/\s+/).length>2);
    flag('suffix',/\b(jr|sr|ii|iii|iv|et al|trustee)\b/i.test(who.name));
    flag('compoundNameRisk',/\b(de|del|van|von|la|le|da|dos|st|san|mac)\s/i.test(who.name));
    flag('punctuationName',/['’-]/.test(who.name));
    flag('twoFullTokens',compact(sent.first_name).length>=2&&compact(sent.last_name).length>=2);
    flag('priorEmails',input.emails?.length);flag('researchLinks',c.research?.sources?.length);
    flag('linkedProfileLink',c.research?.sources?.some(s=>/linkedin\.com\/in\//i.test(s.url)));
    choice('source',norm(who.source),['comptroller','texas comptroller','opensosdata','opencorporates','roll','permits','permit','cad','registry','appraisal','exa','treg','cobalt','texas','sos','filing','county','tx']);
    const ocean=await ctx.db.query('outreachOceanEvidence').withIndex('by_list_contact',q=>q.eq('listId',listId).eq('contactId',c._id)).first();
    flag('evidence',ocean?.organizationId===org&&ocean._creationTime>Date.now()-14*86400000);
    const prior=await ctx.db.query('outreachFreeReviews').withIndex('by_contact_list',q=>q.eq('contactId',c._id).eq('listId',listId)).first();
    if(prior?.organizationId===org){
      count('previous');for(const k of ['linkedCompanies','linkedHomestead','linkedOwners','oceanProbable','oceanConfirmed','oceanMasked','oceanAmbiguous','oceanRejected','oceanProfiles','oceanMissingEmployer','oceanMissingCity','oceanMissingName'])flag(k,prior.stats[k]);
    }
    const peers=new Map();
    for(const field of ['home','mail']){
      if(!c[field])continue;
      const other=await ctx.db.query('outreachContacts').withIndex('by_organization_and_'+field,q=>q.eq('organizationId',org).eq(field,c[field])).take(32);
      for(const row of other)if(row._id!==c._id&&row.company&&compact(row.company)!==compact(company)&&norm(row.person?.name)===norm(who.name))peers.set(row._id,row);
    }
    flag('sameNameSharedAddressKey',peers.size);flag('peerHasVerifiedWorkEmail',[...peers.values()].some(x=>x.emails?.some(e=>e.verified&&e.nameMatch!==false&&e.grade!=='F'&&!/@(gmail|outlook|yahoo|aol|icloud|hotmail)\./i.test(e.email))));
    flag('anyAltCompanyClue',peers.size||who.via&&compact(who.via)!==compact(company)||c.brand&&compact(c.brand)!==compact(company));
  }
  return report;
}

function ready(){
  const f=JSON.parse(cli(['run','outreach:readiness']));
  return {passes:f.passStatus.map(p=>[p.mode,p.state,p.inQueue,p.screened,p.submitted]),
          active:f.lookupQueue.running,queued:f.lookupQueue.waiting,screening:f.bulkDnc.screening};
}
async function main(){
  const out={stage:'scope'};
  try{
    start();
    const list=env('OUTREACH_LEADOCEAN_LIST_ID');
    guard(sha(list)==='e7666e05929ddc65c76e44773a640b88a080fbf663004611e99fc7327d093fe1');
    out.stage='index';
    const rows=run('return await ('+select.toString()+')(ctx,'+json(list)+','+json(prefix)+');');
    guard(rows?.length>0 && rows.length<=25 && new Set(rows.map(r=>r.file)).size===rows.length && new Set(rows.map(r=>r.contact)).size===rows.length &&
      rows.every(r=>r.key===prefix+sha(r.contact).slice(0,20)));
    out.stage='read';
    const compiled=localCode(),origin='https://basic-owl-573.convex.cloud';
    const items=[];
    for(const r of rows){
      const url=new URL(r.url||origin+'/api/storage/'+encodeURIComponent(r.file));
      guard(url.origin===origin&&!url.username&&!url.password&&/^\/api\/storage\/[a-z0-9_-]+$/i.test(url.pathname));
      const res=await fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000)});
      if(!res.ok)out.storageStatus=res.status;
      guard(res.ok);
      const box=await res.text();
      guard(box.length<60000&&/^v1\.[\w-]+\.[\w-]+$/.test(box));
      items.push({ref:r.ref,file:r.file,box});
    }
    out.stage='analyze';
    const results={};
    while(items.length){
      const batch=[items.shift()];
      while(items.length&&batch.length<5&&json(batch).length+json(items[0]).length<78000)batch.push(items.shift());
      const q=compiled+'\nreturn await ('+summarize.toString()+')(ctx,'+json(list)+','+json(batch)+',open,leadMagic);';
      const part=run(q);
      for(const [group,counts] of Object.entries(part)){
        const target=results[group]??={};
        for(const [key,v] of Object.entries(counts)){
          guard(Number.isFinite(v)); target[key]=(target[key]??0)+v;
        }
      }
    }
    guard(Object.values(results).reduce((sum,g)=>sum+g.total,0)===rows.length);
    out.results=results;
    out.stage='state';out.state=ready();
    out.stage='complete';
  }catch{out.diagnostic=diagnostic;out.failed=true;process.exitCode=1;}
  seal(out);
}
main().catch(()=>{process.exitCode=1;});
