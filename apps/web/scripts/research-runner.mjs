import { spawnSync } from "node:child_process";
import { issue, unseal } from "./research-envelope.mjs";

async function run() {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!/^(dev|prod):basic-owl-573\|.+$/.test(key)) throw Error();
  if (!process.env.ENVELOPE)
    return (
      "key " +
      Buffer.from(JSON.stringify(await issue(key))).toString("base64url")
    );
  console.log("::notice::Opening payload");
  const input = await unseal(key, process.env.ENVELOPE);
  console.log("::notice::Payload opened");
  const query = `
    const m=await ctx.db.query("mailboxes").filter(q=>q.and(q.eq(q.field("email"),${JSON.stringify(input.sender)}),q.eq(q.field("revokedAt"),undefined))).unique();
    const o=await ctx.db.get(m.organizationId);
    const u=await ctx.db.get(m.userId);
    const a=await ctx.db.query("memberships").withIndex("by_organization_and_user",q=>q.eq("organizationId",m.organizationId).eq("userId",m.userId)).unique();
    const lists=await ctx.db.query("outreachLists").withIndex("by_organization",q=>q.eq("organizationId",m.organizationId)).collect();
    return {active:!!o.isActive,nameMatch:o.name===${JSON.stringify(input.company)},unlocked:!!o.toolsUnlockedAt,admin:["owner","admin"].includes(a?.role),platform:u?.role==="super_admin",found:lists.some(l=>l.title===${JSON.stringify(input.title)}),single:(await ctx.db.query("mailboxes").withIndex("by_organization",q=>q.eq("organizationId",m.organizationId)).collect()).filter(row=>!row.revokedAt).length===1};
  `;
  const result=spawnSync("../../node_modules/.bin/convex",["run","--inline-query",query],{encoding:"utf8",env:{...process.env,CONVEX_DEPLOY_KEY:key}});
  if(result.status!==0)throw Error();
  const flags=JSON.parse(result.stdout);
  return Object.keys(flags).filter(k=>flags[k]===true).join(" ");
}
run().then(message=>console.log("::notice::Verified flags "+message)).catch(()=>{process.exitCode=1});
