import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { businessEvidence, reviewScout } from "./lib/scoutReview";
import { setup, signUp } from "./test.setup";

const sender = "admin@north.test", company = "North", title = "Saved businesses";
const scout = { prompt: "Rental operators", criteria: "Local business", offer: "Repairs" };
const phone = { number: "+14325551212", kind: "office" as const, source: "https://houses.net/contact" };
const alternate = { email: "tracy@houses.net", source: "https://houses.net/team" };
const input = { name: "Rental Houses", email: "old@houses.net", county: "Midland", why: "Property management" };
const rows = [{ name: input.name, email: input.email, phone, alternate, hold: "risk" as const },
  { name: "Apartments", email: "team@apartments.net" }];
const request = { company, sender, title, rows };
const csv = "Prospect,Email,Subject,Body,Fit,Source\n" +
  rows.map(r => [r.name,r.email,"Hello","Original draft","Rentals","https://houses.net"].join(",")).join("\n");
const original = { sender, company, title, county: input.county, csv };

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
async function fixture(auto = false) {
  vi.useFakeTimers();
  vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS", "");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY","on");
  vi.stubEnv("TREG_TOKEN", "synthetic");
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === "https://mcp.exa.ai/mcp") return new Response("", { status: 429 });
    const email = JSON.parse(String(init.body)).email;
    return Response.json({ output: { valid: true, status: "valid", email },
      _treg: { outcome: "hit", served_by: "fake", charged_micro: 0 } },
      { headers: { "X-Treg-Cost-Micro":"0", "X-Treg-Served-By":"fake" } });
  }));
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, sender);
  await t.run(async ctx => {
    await ctx.db.patch(organizationId, { name: company, address: "1 Main St", city: "Midland", state: "TX", toolsUnlockedAt: new Date().toISOString() });
    await ctx.db.insert("mailboxes", { organizationId, userId, email: sender,
      refreshTokenEnc: "mock", connectedAt: new Date().toISOString(), dailyCap: 5 });
  });
  await t.mutation(internal.emailOutreach.createResearchList, { ...original, ...(auto && { scout }) });
  const batch = () => t.run(ctx => ctx.db.query("outreachEmails").collect());
  const { campaignId } = (await batch())[0];
  const read = () => as.query(api.emailOutreach.campaign, { organizationId, campaignId });
  const finish = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  return { t, as, calls, read, batch, finish, organizationId, campaignId, userId };
}

test("Scout save checks the original recipients through the shared free path only, exactly once", async () => {
  const { t, calls, read, batch, finish } = await fixture(true);
  expect((await read()).owners.every(o => o.scout?.status === "pending")).toBe(true);
  await t.mutation(internal.emailOutreach.createResearchList, { ...original, scout });
  await finish();
  expect(calls.filter(u => u.endsWith("people.email.verify:free"))).toHaveLength(2);
  expect(calls.every(u => u.endsWith("people.email.verify:free") || u === "https://mcp.exa.ai/mcp")).toBe(true);
  expect((await read()).owners.every(o => o.scout?.status === "valid" && o.scout.provider === "Treg")).toBe(true);
  expect((await batch()).every(e => e.status === "draft" && !e.sendAt && e.body === "Original draft")).toBe(true);
});

test("a sealed prior-list review preserves recipients, ranks valid first, and cannot approve an alternative", async () => {
  const { t, as, calls, read, batch, finish, organizationId, campaignId } = await fixture();
  const start = internal.emailOutreach.requestScoutReview;
  await expect(t.mutation(start, { ...request, company: "Someone else" })).rejects.toThrow();
  await expect(t.mutation(start, { ...request, rows: rows.slice(0,1) })).rejects.toThrow();
  await expect(t.mutation(start, { ...request, rows: [{...rows[0], email:"changed@test.net"}, rows[1]] })).rejects.toThrow();
  await expect(t.mutation(start, { ...request, rows: [{...rows[0], phone:{...phone, source:"javascript:alert(1)"}}, rows[1]] })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect(await t.mutation(start, request)).toEqual({state:"started"});
  expect(await t.mutation(start, request)).toEqual({state:"existing"});
  expect(await t.query(internal.emailOutreach.verifyScoutReview, request)).toEqual({members:2,drafts:2,scheduled:0});
  await finish();
  const [first, second] = (await read()).owners;
  expect(first.to).toBe(rows[1].email);
  expect(second.to).toBe(input.email);
  expect(second.scout).toMatchObject({ status: "unsure", alternate: {...alternate,provider:"Treg"}, phone });
  expect((await batch()).every(e => e.status === "draft" && !e.sendAt)).toBe(true);
  await expect(as.mutation(api.emailOutreach.approve, {organizationId,campaignId})).rejects.toThrow(/Scout needs a verified/);
  expect((await batch()).every(e => e.status === "draft" && !e.sendAt)).toBe(true);
  expect(await t.query(internal.emailOutreach.verifyResearchList,original)).toEqual({ members: 2, drafts: 2, scheduled: 0 });
});

test("opt-outs, DNC and disabled providers fail closed", async () => {
  const { t, calls, read, finish, organizationId, userId } = await fixture();
  vi.stubEnv("OUTREACH_FREE_DISCOVERY","off");
  await t.mutation(internal.emailOutreach.requestScoutReview,request);
  await t.run(async ctx => {
    await ctx.db.insert("doNotCall",{phone:"4325551212",list:"asked",addedBy:userId,addedAt:"now"});
    for (const email of [rows[1].email, alternate.email])
      await ctx.db.insert("emailOptOuts",{organizationId,email,at:"now",how:"reply"});
  });
  await finish();
  const owners = (await read()).owners;
  expect(owners.find(o => o.to === input.email)?.scout?.phone).toBeUndefined();
  expect(owners.every(o=>!o.scout?.alternate)).toBe(true);
  expect(owners.find(o=>o.to===rows[1].email)?.scout?.status).toBe("blocked");
  expect(calls).toHaveLength(0);
});

test("business evidence requires the correct business and domain, ignores personal lines and unsafe sources", async () => {
  const page = { url: phone.source, title: "Rental Houses", text:
    "Cell: 432-555-1199\nLeasing Office: 432-555-1212\nOperations: tracy@houses.net" };
  expect(businessEvidence(input, [page])).toEqual({phone:{...phone,kind:"leasing"},alternate:{...alternate,source:phone.source}});
  expect(businessEvidence(input, [{...page,url:"https://other.net"}, {...page,title:"Other company"}])).toEqual({});
  const verify = vi.fn(async () => ({ verdict:"unsure" as const,provider:"treg" as const }));
  const tools = {verify,eligible:async()=>true,now:Date.now,discover:vi.fn(async()=>({alternate}))};
  expect((await reviewScout(input,{hold:"blocked"},tools)).status).toBe("blocked");
  expect(verify).not.toHaveBeenCalled();
  expect(tools.discover).not.toHaveBeenCalled();
  const result = await reviewScout(input,{},tools);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(result.alternate).toBeUndefined();
  expect(result.status).toBe("unsure");
});

test("a complaint flag stops discovery and a missing verifier cannot produce a verified result", async () => {
  const discover = vi.fn(async () => ({phone, alternate}));
  const tools = {eligible:async()=>true,now:Date.now,discover};
  const stopped = await reviewScout(input, {}, {...tools,verify:async()=>({
    provider:"zerobounce",verdict:"invalid",suppressBusiness:true
  })});
  expect(stopped.status).toBe("blocked");
  expect(discover).not.toHaveBeenCalled();
  const result = await reviewScout(input,{}, {...tools,verify:async()=>({verdict:"pause"})});
  expect(result.status).toBe("unavailable");
  expect(result.alternate).toBeUndefined();
  expect(result.phone).toEqual(phone);
});

test("only the exact matching address is updated and later opt-outs hide a suggestion", async () => {
  const {t,read,finish,batch,organizationId} = await fixture();
  await t.mutation(internal.emailOutreach.requestScoutReview,request);
  const [e] = await batch();
  await t.run(async ctx => {
    const c = (await ctx.db.get(e.contactId))!;
    await ctx.db.patch(c._id,{emails:[...c.emails!,{email:"independent@houses.net",source:"lookup"}]});
  });
  await finish();
  await t.run(async ctx => {
    const c = (await ctx.db.get(e.contactId))!;
    expect(c.emails?.[0].verified).toBe(false);
    expect(c.emails?.[1]).toEqual({email:"independent@houses.net",source:"lookup"});
    await ctx.db.insert("emailOptOuts",{organizationId,email:alternate.email,at:"now",how:"reply"});
  });
  expect((await read()).owners.every(o=>!o.scout?.alternate)).toBe(true);
});

test("case, row order and an identical retry cannot multiply requests", async () => {
  const {t,read,calls,finish} = await fixture();
  await t.mutation(internal.emailOutreach.requestScoutReview, {
    ...request, rows: [rows[1], {...rows[0], email:input.email.toUpperCase(),
      alternate:{...alternate,email:alternate.email.toUpperCase()}}]
  });
  expect(await t.mutation(internal.emailOutreach.requestScoutReview,request)).toEqual({state:"existing"});
  await finish();
  expect((await read()).owners[1].scout?.alternate?.email).toBe(alternate.email);
  expect(calls.filter(u=>u.endsWith("people.email.verify:free"))).toHaveLength(2);
});

test("an automatic check pauses on a revoked mailbox and can be resumed by its connector only", async () => {
  const {t,read,calls,finish} = await fixture(true);
  const mailbox = await t.run(async ctx => (await ctx.db.query("mailboxes").unique())!);
  await t.run(async ctx => {
    await ctx.db.patch(mailbox._id, {revokedAt:"now"});
    const {organizationId,userId,refreshTokenEnc,connectedAt,dailyCap} = mailbox;
    await ctx.db.insert("mailboxes",{organizationId,userId,refreshTokenEnc,connectedAt,dailyCap,email:"other@north.test"});
  });
  await finish();
  expect(calls).toHaveLength(0);
  const retry = {...request,rows:rows.map(({email,name})=>({email,name}))};
  await expect(t.mutation(internal.emailOutreach.requestScoutReview,{...retry,sender:"other@north.test"})).rejects.toThrow();
  await t.run(async ctx => {
    for (const m of await ctx.db.query("mailboxes").collect())
      await ctx.db.patch(m._id,{revokedAt:m._id === mailbox._id ? undefined : "now"});
  });
  await t.mutation(internal.emailOutreach.requestScoutReview,retry);
  await finish();
  expect((await read()).owners.every(o=>o.scout?.status==="valid")).toBe(true);
  expect(calls.filter(u=>u.endsWith("people.email.verify:free"))).toHaveLength(2);
});

test("negative identity and changed addresses block provider calls and stale green statuses", async () => {
  const {t,read,calls,batch,finish} = await fixture(true);
  const [one,two] = await batch();
  await t.run(ctx=>ctx.db.patch(one.contactId,{emails:[{email:one.to,source:"lookup",nameMatch:false}]}));
  await finish();
  expect(calls.filter(u=>u.endsWith("people.email.verify:free"))).toHaveLength(1);
  expect((await read()).owners[0].scout?.status).toBe("valid");
  await t.run(ctx=>ctx.db.patch(two.contactId,{emails:[{email:"someone@apartments.net",source:"lookup"}]}));
  expect((await read()).owners.every(o=>o.scout?.status==="blocked")).toBe(true);
});

test("two lists never recommend the same alternative in one company", async () => {
  const {t,finish,batch} = await fixture();
  await t.mutation(internal.emailOutreach.requestScoutReview,request);
  await finish();
  const otherTitle = "Additional operators";
  await t.mutation(internal.emailOutreach.createResearchList, {...original,title:otherTitle,
    csv:csv.replace(input.email,"one@houses.net").replace(rows[1].email,"two@apartments.net")});
  await t.mutation(internal.emailOutreach.requestScoutReview,{...request,title:otherTitle,
    rows:[{...rows[0],email:"one@houses.net"},{...rows[1],email:"two@apartments.net"}]});
  await finish();
  expect((await batch()).filter(e=>e.scout?.result.alternate?.email===alternate.email)).toHaveLength(1);
});

test("an unavailable verifier retries only unfinished addresses", async () => {
  const {t,read,calls,finish} = await fixture(true);
  vi.stubEnv("OUTREACH_FREE_DISCOVERY","off");
  await finish();
  expect((await read()).owners.every(o=>o.scout?.status==="unavailable")).toBe(true);
  vi.stubEnv("OUTREACH_FREE_DISCOVERY","on");
  const retry = {...request,rows:rows.map(({email,name})=>({email,name}))};
  await t.mutation(internal.emailOutreach.requestScoutReview,retry);
  await finish();
  await t.mutation(internal.emailOutreach.requestScoutReview,retry);
  await finish();
  expect(calls.filter(u=>u.endsWith("people.email.verify:free"))).toHaveLength(2);
  expect((await read()).owners.every(o=>o.scout?.status==="valid")).toBe(true);
});
