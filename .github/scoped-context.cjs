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
  guard(/^(?:prod|dev):basic-owl-573\|.+$/.test(deployment)&&process.env.GITHUB_REF==='refs/heads/ops/email-context-74ad'&&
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
  const logic=section(lib,'const SAME_WORD:', '/** Words that only')+
    section(readFileSync('convex/lib/freeDiscovery.ts','utf8'),'export const brand =','// Only a named')+
    section(readFileSync('convex/lib/investorDiscovery.ts','utf8'),'export function mailbox(', 'export function evidence(')+
    section(readFileSync('convex/outreach.ts','utf8'),'export const freeIdentity =','export async function savedFreeCandidate(')+
    section(readFileSync('convex/freePass.ts','utf8'),'export const snapshot =','export const officerGroup');
  return compile(logic+'\n'+secret+'\n'+adapter.replace('fetchFn: Fetch = fetch','fetchFn: Fetch').replace('https://api.leadmagic.io/v1','offline'));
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
    const group=addr?'hit':b.domain?'domainOnly':'noDomain';
    const g=report[group]??={};
    const count=(k,n=1)=>g[k]=(g[k]??0)+n;
    const flag=(k,v)=>{if(v)count(k)};
    const category=raw=>norm(raw).split(' ').slice(0,10).map(x=>/^(?:no|not|found|valid|unknown|invalid|result|email|emails|domain|address|failed|verification|risky|riskyemail|deliverable|undeliverable|verified|verifiable|unverified|unverifiable|missing|accept|all|catch|catchall|mail|invalidemail|find|could|be|anything|exist|does|successful|success|ok|false|empty|error|inconclusive|cannot|data|company|mx|server|unavailable|person|bad|none|available|unable|to|a|match|confidently|identify|determine|can|be|t|is|was|detected|only|confidence|low|search|incomplete|failure|[0-9])$/.test(x)?x:'*').join('-');
    count('total');count('status_'+category(b.status));
    flag('locationNonempty',Object.values(b.company_location??{}).some(x=>typeof x==='string'&&x.trim().length));
    flag('strictDomain',b.domain&&matchesBrand(b.domain,company));
    flag('exactDomainLabel',b.domain&&compact(brand(company))===compact(b.domain.split('.')[0]));
    flag('namedEmail',addr&&mailbox(b.email,who.name)==='named');
    flag('office',addr&&mailbox(b.email,who.name)==='office');
    flag('hitSameNormalizedCompany',b.company_name&&brand(company)===brand(b.company_name));
    flag('hitSameState',b.company_location?.state&&norm(b.company_location.state)===norm(input.mailing?.state));
    flag('hitSameCity',b.company_location?.city&&norm(b.company_location.city)===norm(input.mailing?.city));
    flag('hasMX',b.has_mx);flag('googleMicrosoft',/google|microsoft|outlook/i.test(String(b.mx_provider)+String(b.mx_record)));
    flag('llc',/\bl\.?\s*l\.?\s*c\b/i.test(company));
    flag('propertyWords',/\b(realty|propert(?:y|ies)|real estate|rentals?|invest(?:ments?|ors?)?|holdings?|land|homes?|capital|assets?|partners?|housing|ventures?|estates?)\b/i.test(company));
    flag('txComptroller',who.source==='tx-comptroller');flag('state',who.source==='opensosdata');flag('roll',who.source==='roll');
    const agent=/\bagent\b/i.test(who.title);
    const short=compact(sent.first_name).length<2;
    flag('agent',agent);flag('registeredAgent',/\bregistered agent\b/i.test(who.title));flag('trustee',/\btrustee\b/i.test(who.title));
    flag('management',/\b(manag\w*|member|owner|director|president|partner|ceo|principal)\b/i.test(who.title));
    flag('firstInitial',short);flag('initialOrAgent',short||agent);
    flag('middleOrSuffix',who.name.trim().split(/\s+/).length>2);
    flag('compoundNameRisk',/\b(de|del|van|von|la|le|da|dos|st|san|mac)\s/i.test(who.name));
    const peers=new Map();
    for(const field of ['home','mail']){
      if(!c[field])continue;
      const other=await ctx.db.query('outreachContacts').withIndex('by_organization_and_'+field,q=>q.eq('organizationId',org).eq(field,c[field])).take(32);
      for(const row of other)if(row._id!==c._id&&row.company&&compact(row.company)!==compact(company)&&norm(row.person?.name)===norm(who.name))peers.set(row._id,row);
    }
    const via=who.via&&compact(who.via)!==compact(company);
    const alt=!!(peers.size||via||c.brand&&compact(c.brand)!==compact(company));
    flag('differentFiling',via);flag('peers',peers.size);
    flag('alt',alt);flag('altAndAgent',alt&&agent);
    flag('altAndShort',alt&&short);
    const id=freeIdentity(c);
    const saved=await ctx.db.query('outreachFreeCandidates').withIndex('by_contact',q=>q.eq('contactId',c._id)).first();
    flag('savedPending',saved?.organizationId===org&&saved.identity===id&&saved.pending&&saved._creationTime>Date.now()-90*86400000);
    const prior=await ctx.db.query('outreachFreeReviews').withIndex('by_contact_list',q=>q.eq('contactId',c._id).eq('listId',listId)).first();
    if(prior?.organizationId===org){
      for(const [key,val] of Object.entries(prior.stats)){
        if(val>0&&/^oceanReason(WeakName|WeakLocation|WeakAffiliation|LocationMismatch|NameMismatch|Masked|Former|Unsafe|Employer|Address|Suppressed|InvalidId)$/.test(key))count(key);
      }
    }
    const names=[company,c.name,who.via,c.brand,...[...peers.values()].map(x=>x.company)].filter(Boolean).map(x=>brand(x.replace(/&/g,' AND ')));
    const ocean=await ctx.db.query('outreachOceanEvidence').withIndex('by_list_contact',q=>q.eq('listId',listId).eq('contactId',c._id)).first();
    let clue=false;
    if(ocean?.organizationId===org&&ocean._creationTime>Date.now()-14*86400000){
      const saved=JSON.parse(await openBox(ocean.box));
      if(saved.scope.listId!==listId||saved.scope.contactId!==c._id)throw Error();
      count('evidence');
      if(saved.scope.identity===snapshot(c)){
        count('evidenceCurrent');
        flag('evidenceThin',saved.thin);flag('evidenceHasRows',saved.rows.length);
        const rows=saved.rows.filter(o=>o.contact_data?.contact_current_experiences?.some(j=>j.company_name&&j.current!==false&&!j.end_date));
        const employers=rows.flatMap(o=>o.contact_data.contact_current_experiences.filter(j=>j.company_name&&j.current!==false&&!j.end_date).map(j=>brand(j.company_name.replace(/&/g,' AND '))));
        const overlap=employers.some(e=>names.includes(e)&&e.length>=4);
        clue=!!employers.length;
        flag('oceanEmployer',clue);
        flag('oceanSameNormalized',overlap);flag('oceanNoExactOverlap',clue&&!overlap);
        flag('oceanOnlyOther',clue&&!overlap&&!alt);
        flag('oceanNamesExact',rows.some(o=>norm(o.profile_data?.profile_full_name)===norm(who.name)));
        flag('oceanFullFirstLast',rows.some(o=>{const w=tokens(o.profile_data?.profile_full_name);return w.length>1&&w[0]===norm(sent.first_name)&&w.at(-1)===norm(sent.last_name)}));
        flag('oceanAltOverlap',clue&&alt);
        flag('oceanHasEmailSignal',rows.some(o=>o.contact_data.has_email===true));
      }
    }
    flag('altOrEmployer',alt||clue);
    flag('altOrEmployerCleanName',!agent&&!short&&(alt||clue));
    flag('neither',!(alt||clue));
    flag('anyIssueOrClue',agent||short||alt||clue);
    const county=list.definition.county;
    const parcels=await ctx.db.query('parcels').withIndex('by_county_and_owner_key',q=>q.eq('county',county).eq('ownerKey',c.key)).take(24);
    const dba=/\b(?:d[./ ]*b[./ ]*a|doing business as)\b\.?/i;
    const legal=s=>plainName((s||'').split(dba,1)[0].replace(/&/g,' AND '));
    const owned=parcels.filter(x=>x.companyOwned&&!x.retiredAt&&legal(x.owner)===legal(company));
    const keys=[...new Set(owned.map(x=>x.addressKey).filter(Boolean))].slice(0,12);
    flag('ownedSites',keys.length);count('sitesChecked',keys.length);
    flag('propertyAlias',owned.some(x=>dba.test(x.owner)));
    let outlet=false,outletAlias=false,linkedPermit=false,permitAlias=false;
    for(const key of keys){
      const outlets=await ctx.db.query('outlets').withIndex('by_county_and_address_key',q=>q.eq('county',county).eq('addressKey',key)).take(8);
      for(const o of outlets)if(legal(o.taxpayer)===legal(company)){
        outlet=true;
        if(dba.test(o.taxpayer)||plainName(o.name)!==legal(company))outletAlias=true;
      }
      const permits=await ctx.db.query('permits').withIndex('by_county_and_address_key',q=>q.eq('county',county).eq('addressKey',key)).take(12);
      const deed=owned.find(x=>x.addressKey===key)?.deedDate;
      for(const p of permits){
        if(deed&&p.appliedAt.slice(0,10)<deed||/\b(void|voided|withdrawn|expired|cancell?ed|denied|rejected)\b/i.test(p.status??''))continue;
        for(const entry of p.contacts??[])if(/^owner(?: applicant)?$/i.test(entry.role?.trim())&&norm(entry.person)===norm(who.name)&&legal(entry.company)===legal(company)){
          linkedPermit=true;if(dba.test(entry.company))permitAlias=true;
        }
      }
    }
    flag('linkedOutlet',outlet);flag('linkedPermit',linkedPermit);flag('alias',outletAlias||permitAlias);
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
    guard(rows?.length===23 && new Set(rows.map(r=>r.file)).size===rows.length && new Set(rows.map(r=>r.contact)).size===rows.length &&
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
      while(items.length&&batch.length<4&&json(batch).length+json(items[0]).length<78000)batch.push(items.shift());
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
  }catch{out.failed=true;process.exitCode=1;}
  seal(out);
}
main().catch(()=>{process.exitCode=1;});
