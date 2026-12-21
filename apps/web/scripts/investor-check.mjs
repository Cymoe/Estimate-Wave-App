import {spawnSync} from 'node:child_process';
const key=process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi,'|');
function check(ok,n){ if(!ok) throw Error(n); }
check(/^(?:prod|dev):basic-owl-573\|.+/.test(key),'Deployment mismatch');
const json=JSON.stringify;
const output=(k,v)=>console.log('OUTREACH',k,json(v));
const ids=['v5713yqq0rebh6b3gyv48g5s118me6cj','v57889mhyjmv1qh169vj6c1dax8mfhp2'];
function run(name,args,user){
  check(['--inline-query','freePass:status','freePass:checkBalances'].includes(name),'Unsupported operation');
  const options=user?['--identity',json({subject:user})]:[];
  const r=spawnSync('../../node_modules/.bin/convex',['run',...options,name,typeof args==='string'?args:json(args)],
    {encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(r.status!==0) {
    const diagnosis=(r.stderr??'').match(/too many (?:bytes|documents|reads|writes)|UNAUTHENTICATED|FORBIDDEN|INVALID|NOT_FOUND|timed out|[0-9]+ (?:MiB|bytes)|SyntaxError|[A-Za-z]+Error|conflict|exceeded|unauthorized|limit exceeded|not a function|invalid arguments|already active/ig);
    output('diagnosis',{name,exit:r.status,diagnosis,code:r.error?.code}); throw Error('Convex request failed');
  }
  if(name==="freePass:status" && !r.stdout.trim())return null;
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
`;
const scope=read(base+`
 const investors=(await ctx.db.query("outreachLists").withIndex("by_organization",q=>q.eq("organizationId",organizationId)).collect()).filter(l=>!l.removing&&l.definition.who==="investor");
 const used=(await ctx.db.query("outreachLiteUsage").withIndex("by_month",q=>q.eq("month",new Date().toISOString().slice(0,7))).first())?.reserved??0;
 return {organizationId,userId:user._id,used,investors:investors.map(l=>({id:l._id,title:l.title,def:l.definition,rows:l.rowCount,total:l.total,archived:!!l.archivedAt,filling:!!l.filling,done:l.done}))};
`);
check(scope,"Wrong organization");
const {organizationId,userId,used,investors}=scope;
const l=investors.find(l=>l.id==="v57bz18cn02hfbh949g3ray7y58jaabp");
check(l&&l.def.minParcels===5&&l.def.county==="Midland"&&l.def.companyOwned===true&&l.rows===180&&!l.archived&&!l.filling,"List mismatch");
const target={organizationId,companyListId:l.id};
const status=()=>run("freePass:status",target,userId);
for(const [automatic,total] of [[false,1963],[true,1352]]){
 const p=run("freePass:status",{organizationId,automatic},userId);
 output("land",{automatic,total:p?.total,state:p?.state,completed:p?.completed});
 check(p?.state==="stopped"&&p.total===total&&!p.batchOpen,"Land not paused");
}

const pass=status();
check(pass?.total===180&&pass.savedChecks&&!pass.automatic,"Unexpected pass");
output("investor status",{state:pass.state,enabled:pass.verifiers,remaining:pass.savedChecks.remaining,total:pass.total,wake:pass.wake,paidFollowups:pass.screened+pass.submitted});
const balances=run("freePass:checkBalances",{organizationId},userId);
check(balances?.length===4,"Expected four direct verifier entries");
output("free verifier settings",balances.map(({name,status})=>({name,status})));
function envNames(){
 const result=spawnSync('../../node_modules/.bin/convex',['env','list','--names-only'],{encoding:'utf8',timeout:60000,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
 check(result.status===0,'Could not check settings');
 const names=result.stdout.trim().split(/\s+/);
 return names.filter(n=>/^[a-z0-9_]+$/i.test(n)&&/ZEROBOUNCE|BOUNCELAYER|EMAIL_?VALIDATION|REOON|OUTREACH_FREE_EMAIL_ACCOUNTS|TREG_TOKEN|TREG_API_KEY|TREG_TEAM_TOKEN/i.test(n));
}
output("configured names",envNames());

check(process.env.GITHUB_RUN_ATTEMPT==="1" && !pass.submitted && !pass.screened && !pass.totalCents,"Unsafe state");
function setMissing(vars) {
  const entries=Object.entries(vars);
  check(entries.every(([n,v])=>["OUTREACH_FREE_EMAIL_ACCOUNTS","BOUNCELAYER_FREE_API_KEY","BOUNCELAYER_CLAIM_URL"].includes(n)&&typeof v==="string"&&v.length<1800&&!/[\r\n"'#\s]/.test(v)),"Invalid setup values");
  const input=entries.map(([n,v])=>n+"="+v+"\n").join("");
  const set=()=>spawnSync('../../node_modules/.bin/convex',['env','set'],{input,encoding:'utf8',timeout:60000,env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  let saved=set();
  if(saved.status!==0)saved=set();
  check(saved.status===0,"Could not store new settings");
  const after=envNames();
  check(entries.every(([name])=>after.includes(name)),"Settings not saved");
}
const names=envNames();
if(!names.includes("OUTREACH_FREE_EMAIL_ACCOUNTS")) {
  setMissing({OUTREACH_FREE_EMAIL_ACCOUNTS:"emailvalidation,bouncelayer,zerobounce,reoon"});
  output("free accounts setting",{saved:true});
}
if(!names.some(n=>n.startsWith("BOUNCELAYER"))) {
  // Official one-time agent registration. No payment method, emails or owner data.
  const r=await fetch("https://api.bouncelayer.com/api/auth/agent/register",{
    method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},
    body:json({type:"anonymous",label:"Webb Leads Outreach"}),signal:AbortSignal.timeout(25000)
  }).catch(()=>null);
  output("agent registration",{http:r?.status??0});
  if(r?.ok) {
    const a=await r.json().catch(()=>null);
    const b=a?.data??a;
    const token=b?.api_key??b?.key??b?.apiKey;
    const url=b?.claim_url??b?.claimUrl;
    check(typeof token==="string"&&token.length>15&&typeof url==="string"&&/^https:\/\/(?:www\.|app\.|api\.)?bouncelayer\.com\//i.test(url),"Unable to validate registration reply");
    setMissing({BOUNCELAYER_FREE_API_KEY:token,BOUNCELAYER_CLAIM_URL:url});
    output("BounceLayer setup",{saved:true});
  }
}
const configured=status();
output("enabled",configured.verifiers);
output("free balances",run("freePass:checkBalances",{organizationId},userId));
