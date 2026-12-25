import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { freeCompany } from "./lib/freeCompany";

const company = "Mesa Ridge Land LLC";
const host = "mesaridgeland.com";
const name = "Dana Reyes";
const office = "4325550183";
const email = "office@" + host;
const mailing = { address: "1 HARBOR DR", city: "MIDLAND", state: "TX", zip: "79706" };
const profile = { company_name: company, company_url: host, company_phone: office, home_page_email: email,
  city: "Midland", region_code: "TX", country_code: "US" };
const headers = { "X-Treg-Cost-Micro": "0", "X-Treg-Served-By": "demo" };
const hit = (output: object) => Response.json({ _treg: { served_by: "demo", outcome: "hit", charged_micro: 0 }, output }, { headers });
const raw = (data: unknown) => Response.json(data, { headers });
const verify = () => hit({ valid: true, status: "valid" });
const freeArgs = { token: "test", input: { name: company, company, mailing }, needPhone: true, needEmail: true,
  blocked: [], search: async () => [] };

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function fixture(controlScheduler = false) {
  // Vitest keeps the initial clock if useFakeTimers is called again. Install
  // scheduler mocks up front so a pending wake cannot leak into another test.
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"),
    toFake: controlScheduler ? ["Date", "setTimeout", "clearTimeout"] : ["Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("TREG_TOKEN", "only-a-test");
  // Even with every paid service enabled, this path must never call one.
  for (const key of ["Tracerfy", "BATCHDATA_API_KEY", "LEADMAGIC_API_KEY", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY",
    "ANTHROPIC_API_KEY", "HUNTER_API_KEY", "COBALT_API_KEY", "SOSDATA_API_KEY"]) vi.stubEnv(key, "mock");
  vi.stubEnv("TX_COMPTROLLER_API_KEY", "");
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "owner@test.example");
  const at = new Date().toISOString();
  const [firm, owner] = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 10000, outreachFreeUsed: 5 });
    const base = { organizationId, mailing, properties: 1, totalValueCents: 0, why: "Land", listIds: [], status: "new" as const, createdAt: at };
    return [
      await ctx.db.insert("outreachContacts", { ...base, kinds: ["land"], key: "firm", company, name: company }),
      await ctx.db.insert("outreachContacts", { ...base, kinds: ["land"], key: "owner", name: "Owner Individual" }),
    ];
  });
  const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (String(url).startsWith("https://mcp.exa.ai/")) return new Response("", { status: 503 });
    const path = new URL(String(url)).pathname;
    switch (path) {
      case "/call/hunter.domain-finder:free": return raw({ data: [{ domain: host, company_name: company }] });
      case "/call/quickenrich.people.search:free": return raw({ data: [profile] });
      case "/call/treg.people.search:free": return hit({ people: [{ name, company_domain: host, title: "Owner", country: "US" }] });
      case "/call/treg.people.email.verify:free": return verify();
      case "/call/hlrlookup.people.phone.validate:free":
        return raw({ results: [{ detected_telephone_number: "1" + office, error: "NONE", telephone_number_type: "MOBILE", credits_spent: 0 }] });
      default: throw new Error("Unexpected provider");
    }
  });
  vi.stubGlobal("fetch", request);
  const start = (contactIds = [firm, owner, firm]) => as.mutation(api.freePass.start, { organizationId, contactIds, title: "Combined land" });
  const status = async () => (await as.query(api.freePass.status, { organizationId }))!;
  const read = () => t.run(async ctx => (await ctx.db.get(firm))!);
  const finish = () => t.finishAllScheduledFunctions(() => {});
  return { t, as, organizationId, userId, firm, owner, request, read, start, finish, status };
}

test("only an explicit free pass runs, counts each owner once and stores no unscreened phone in the contact or report", async () => {
  const { t, organizationId, request, read, start, finish, status } = await fixture();
  await finish();
  expect(await status()).toBeNull();
  expect(request).not.toHaveBeenCalled();
  await start();
  await finish();
  const result = await status();
  expect(result).toMatchObject({ total: 2, completed: 2, state: "done", people: 1, emails: 1, screen: 1, missing: 1,
    noEmail: 1, neither: 1, totalCents: 300, missingCents: 100, screenCents: 200 });
  const c = await read();
  expect(c.person).toMatchObject({ name, source: "treg" });
  const tracker = await t.run(ctx => ctx.db.query("outreachTregStats").collect());
  // The direct target is known. The fixture header says "demo" instead of
  // Hunter, so the returned domain is not a confirmed provider hit.
  expect(tracker).toContainEqual(expect.objectContaining({ organizationId, provider: "hunter", route: "hunter.domain-finder", unknown: 1, hit: 0 }));
  expect(tracker.reduce((n, r) => n + r.hit + r.miss + r.error + r.unknown, 0))
    .toBe(request.mock.calls.filter(([url]) => String(url).startsWith("https://treg.to/")).length);
  expect(c.emails).toEqual([{ email, verified: true, source: "quickenrich" }]);
  expect(c.phones).toBeUndefined();
  expect(JSON.stringify([result, c])).not.toContain(office);
  expect(c.enrichment?.phone.status).toBe("locked");
  await t.run(async ctx => {
    expect((await ctx.db.query("outreachFreeCandidates").unique())?.phone).toMatchObject({ number: office, line: "work", type: "mobile" });
    expect(await ctx.db.query("outreachQueue").collect()).toEqual([]);
    expect(await ctx.db.query("outreachDncBatches").collect()).toEqual([]);
    expect(await ctx.db.query("walletTransactions").collect()).toEqual([]);
    expect(await ctx.db.get(organizationId)).toMatchObject({ walletBalanceCents: 10000, outreachFreeUsed: 5 });
  });
  expect(request).toHaveBeenCalledTimes(6);
  for (const [url, options] of request.mock.calls) {
    expect(String(url) + String(options?.body)).not.toMatch(/Individual|HARBOR|79706/);
    if (String(url) === "https://mcp.exa.ai/mcp") continue;
    expect(String(url)).toMatch(/^https:\/\/treg\.to\/call\/[a-z.-]+:free(?:\?|$)/);
    expect(new Headers(options?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
    expect(options?.redirect).toBe("error");
  }
});

test("a screening hold and a changed wallet ceiling block payment, then only the approved phone reaches DNC", async () => {
  const { t, as, organizationId, start, finish, status, request } = await fixture();
  await start();
  await finish();
  const { passId, generation } = await status();
  const entry = { passId, generation, organizationId, mode: "screen" as const, maxCents: 200 };
  const id = await t.run(ctx => ctx.db.insert("sourceCredit", { source: "tracerfy", note: "Low", since: new Date().toISOString(), probeAt: Date.now() }));
  await expect(as.mutation(api.freePass.approve, entry)).rejects.toThrow(/Tracerfy/);
  await t.run(ctx => ctx.db.delete(id));
  await expect(as.mutation(api.freePass.approve, { ...entry, maxCents: 0 })).rejects.toThrow(/Price changed/);
  expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
  request.mockClear();
  expect(await as.mutation(api.freePass.approve, entry)).toMatchObject({ queued: 1, chargedAtMost: 200 });
  await expect(as.mutation(api.freePass.approve, entry)).rejects.toThrow(/latest totals/);
  expect(await t.run(ctx => ctx.db.query("outreachQueue").unique())).toMatchObject({
    state: "screening", fields: ["phone"], screen: { phones: [{ number: office }] },
  });
  expect(request).not.toHaveBeenCalled();
});

test("a daily verification cap defers only the affected company and protects the candidate until tomorrow", async () => {
  const { t, request, start, status, finish, read } = await fixture();
  const mock = request.getMockImplementation()!;
  let blocked = true;
  request.mockImplementation(async (u, options) => {
    if (blocked && String(u).includes("email.verify")) return new Response("", { status: 429 });
    return mock(u, options);
  });
  await start();
  await finish();
  const p = await status();
  expect(p).toMatchObject({ state: "waiting", completed: 1, total: 2, missing: 1, emails: 0 });
  expect((await read()).emails).toBeUndefined();
  expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
  blocked = false;
  request.mockClear();
  vi.setSystemTime(p.wake! + 1);
  await t.mutation(internal.freePass.step, { passId: p.passId, generation: p.generation });
  await finish();
  expect(await status()).toMatchObject({ state: "done", completed: 2, missing: 1, screen: 1, emails: 1 });
  expect(request.mock.calls.map(([u]) => u)).toEqual(["https://treg.to/call/treg.people.email.verify:free"]);
});

test("paused or cross-organization work cannot run, and the owner can finish with local results", async () => {
  const { t, as, organizationId, request, start, finish, status } = await fixture();
  const outsider = await signUp(t, "other@test.example");
  const id = await start();
  const args = { organizationId, passId: id, generation: 0 };
  await expect(outsider.as.query(api.freePass.status, { organizationId })).rejects.toThrow(/access/);
  await expect(outsider.as.mutation(api.freePass.control, { ...args, action: "stop" })).rejects.toThrow(/access/);
  await as.mutation(api.freePass.control, { ...args, action: "stop" });
  await finish();
  const paused = await status();
  expect(paused.state).toBe("stopped");
  await as.mutation(api.freePass.control, { ...args, generation: paused.generation, action: "finish" });
  await finish();
  expect(await status()).toMatchObject({ state: "done", missing: 2, completed: 2 });
  expect(request).not.toHaveBeenCalled();
});

test("Crustdata and the company allowance can recover an office contact after a domain miss", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(raw({ data: [] }))
    .mockResolvedValueOnce(raw([{ matches: [{ confidence_score: 1, company_data: { basic_info: { name: company, primary_domain: host } } }] }]))
    .mockResolvedValueOnce(raw({ data: [{ ...profile, city: "Odessa" }] }))
    .mockResolvedValueOnce(hit({ name: company, domain: host, location: "Midland, TX", phone: office, emails: [email] }))
    .mockResolvedValueOnce(raw({ results: [] })).mockResolvedValueOnce(verify());
  const found = await freeCompany({ ...freeArgs, input: { ...freeArgs.input, person: { name, source: "roll" } } }, request);
  expect(found.phone).toMatchObject({ number: office, source: "treg-company" });
  expect(found.email).toMatchObject({ email, source: "treg-company", verified: true });
  expect(request.mock.calls[1][0]).toContain("crustdata.companies.identify:free");
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({ domain: host });
});

test("reject nonzero receipts, wrong locations and free verification without a clear deliverability verdict", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async u => {
    if (String(u).includes("quickenrich")) return Response.json({ data: [profile] }, { headers: { "X-Treg-Cost-Micro": "1" } });
    if (String(u).includes("companies.enrich")) return hit({ name: company, domain: host, location: "Midland, MI", phone: office });
    return hit({ valid: true, status: "catch-all" });
  });
  const found = await freeCompany({ ...freeArgs, email: { email, source: "permits" } }, request);
  expect(found.email).toBeUndefined();
  expect(found.phone).toBeUndefined();
  expect(request.mock.calls.every(([u]) => String(u).includes(":free"))).toBe(true);
});


test("two overlapping synthetic lists finish as 1,964 unique individuals without requests or wallet activity", async () => {
  const { t, organizationId, request, start, finish, status } = await fixture();
  const ids: Id<"outreachContacts">[] = [];
  for (let offset = 0; offset < 1964; offset += 200) {
    ids.push(...await t.run(async ctx => {
      const batch = [];
      for (let i = offset; i < Math.min(1964, offset + 200); i++) {
        batch.push(await ctx.db.insert("outreachContacts", {
          organizationId, mailing, properties: 1, totalValueCents: 0, why: "Test", listIds: [], status: "new",
          kinds: ["land"], createdAt: new Date().toISOString(), key: "synthetic-" + i, name: "Test Individual " + i,
        }));
      }
      return batch;
    }));
  }
  await start([...ids.slice(0, 970), ...ids.slice(928)]);
  // convex-test yields after 20 idle turns. This fixture spans 41 scheduled batches.
  for (let i = 0; i < 5 && (await status()).state === "running"; i++) await finish();
  expect(await status()).toMatchObject({ state: "done", total: 1964, completed: 1964, missing: 1964, neither: 1964, totalCents: 196400 });
  expect(request).not.toHaveBeenCalled();
  expect(await t.run(ctx => ctx.db.query("outreachQueue").first())).toBeNull();
  expect(await t.run(ctx => ctx.db.query("walletTransactions").first())).toBeNull();
}, 20000);

const publicText = 'Individual Owner · 1 Harbor Drive, Midland TX 79706 · individual.owner@example.com · (432) 555-0183';
function page(text=publicText) {
  return {url:'https://public.example/profile',title:'Individual Owner',text};
}
async function autoFixture() {
  const f = await fixture();
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY","true");
  vi.stubEnv("OUTREACH_EXA_STARTER_KEY","synthetic-starter");
  vi.stubEnv("EXA_API_KEY","never-use");
  const {as,organizationId,owner,request}=f;
  const query={organizationId,automatic:true};
  request.mockImplementation(async(url,init)=>{
    if (url==="https://api.exa.ai/search") return Response.json({results:[page()]});
    if (String(url).endsWith("people.email.verify:free") && new Headers(init?.headers).get("X-Treg-Route-Max-Cost")==="0")return verify();
    throw new Error("Unexpected provider");
  });
  return {...f,run:(contactIds=[owner])=>as.mutation(api.freePass.start,{...query,contactIds,title:"Synthetic owners"}),
    auto:async()=>(await as.query(api.freePass.status,query))!};
}

test("a separate automatic queue reuses private candidates, checks only individuals and never initiates paid work",async()=>{
  const {t,as,organizationId,run,auto,start,status,firm,owner,request,finish}=await autoFixture();
  await start([owner]);await finish();
  const previous=await status();
  expect(await auto()).toBeNull();
  expect(request).not.toHaveBeenCalled();
  await run([owner,firm,owner]);await finish();
  const result=await auto();
  expect(result).toMatchObject({total:2,skipped:1,state:"done",searches:1,screen:1,emails:1,noEmail:0});
  expect(await status()).toEqual(previous);
  expect(request).toHaveBeenCalledTimes(2);
  const [url,init]=request.mock.calls[0];
  expect(url).toBe("https://api.exa.ai/search");
  expect(new Headers(init?.headers).get("x-api-key")).toBe("synthetic-starter");
  expect(JSON.parse(String(init?.body))).toMatchObject({type:"lite",numResults:4});
  expect(String(init?.body)).not.toMatch(/harbor|79706/i);
  await t.run(async ctx=>{
    const c=await ctx.db.get(owner);
    expect(c?.emails?.[0]).toMatchObject({verified:true,email:"individual.owner@example.com"});
    expect(JSON.stringify([c,result])).not.toContain(office);
    expect((await ctx.db.query("outreachFreeCandidates").unique())?.phone?.number).toBe(office);
    for(const table of ["outreachQueue","outreachDncBatches","walletTransactions","outreachIndividualBatches"] as const)
      expect(await ctx.db.query(table).first()).toBeNull();
  });
  await expect(as.mutation(api.freePass.approve,{organizationId,passId:result.passId,generation:result.generation,mode:"missing",maxCents:100})).rejects.toThrow(/free only/);
  await run();await finish();
  expect((await auto()).searches).toBe(0);
  expect(request).toHaveBeenCalledTimes(2);
});

test("an exhausted free allowance holds the same owner until next UTC month and stale jobs cannot advance it",async()=>{
  const {t,run,auto,finish,request,as,organizationId}=await autoFixture();
  await t.run(ctx=>ctx.db.insert("outreachLiteUsage",{month:"2026-11",reserved:2500}));
  const passId=await run();await finish();
  const waiting=await auto();
  expect(waiting).toMatchObject({state:"waiting",completed:0,searches:0,wake:Date.parse("2026-12-01T00:05:00Z")});
  expect(request).not.toHaveBeenCalled();
  const job={generation:waiting.generation,passId};
  await as.mutation(api.freePass.control,{...job,organizationId,action:"stop"});
  vi.setSystemTime(waiting.wake!);
  await t.mutation(internal.freePass.step,job);
  expect(request).not.toHaveBeenCalled();
  await as.mutation(api.freePass.control,{...job,organizationId,generation:(await auto()).generation,action:"resume"});
  await finish();
  expect(await auto()).toMatchObject({state:"done",completed:1,emails:1,screen:1});
});

test("a denied Treg check holds the email and retries just verification without a second search",async()=>{
  const {t,request,finish,run,owner,auto}=await autoFixture();
  request.mockResolvedValueOnce(Response.json({results:[page()]})).mockResolvedValueOnce(raw({valid:true,status:"valid"}));
  const passId=await run();await finish();
  const p=await auto();
  expect(p).toMatchObject({state:"waiting",deferred:0,completed:0,emails:0});
  expect((await t.run(ctx=>ctx.db.get(owner)))?.emails).toBeUndefined();
  vi.setSystemTime(p.wake!);
  await t.mutation(internal.freePass.step,{passId,generation:p.generation});await finish();
  expect(await auto()).toMatchObject({state:"done",emails:1,screen:1,searches:1});
  expect(request.mock.calls.map(([url])=>new URL(String(url)).hostname)).toEqual(["api.exa.ai","treg.to","treg.to"]);
});

test("default automation is keyless even with paid keys present, defers rejected requests, and never substitutes a paid source",async()=>{
  const {run,auto,request,finish}=await autoFixture();
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY","");
  request.mockResolvedValueOnce(new Response(null,{status:429}));
  await run();await finish();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe("https://mcp.exa.ai/mcp");
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/synthetic-starter|never-use/);
  expect(await auto()).toMatchObject({state:"waiting",starter:false,completed:0});
});

// Optional scale fixture. Mock transport only, empty public results for every owner.
test("combines overlapping individual lists into a single automatic run",async()=>{
  const {t,organizationId,run,auto,request,finish}=await autoFixture();
  const count=process.env.TEST_WATERFALL_SCALE==="1"?1353:8;
  const ids: Id<"outreachContacts">[]=[];
  for(let offset=0;offset<count;offset+=150){
    ids.push(...await t.run(async ctx=>{
      const batch=[];
      for(let i=offset;i<Math.min(count,offset+150);i++){
        const suffix=String.fromCharCode(65+Math.floor(i/676),65+Math.floor(i/26)%26,65+i%26);
        batch.push(await ctx.db.insert("outreachContacts",{
          organizationId,mailing:{...mailing,address:(i+1)+" Example Ln"},properties:1,totalValueCents:0,why:"Test",
          listIds:[],status:"new",kinds:["land"],createdAt:new Date().toISOString(),key:"synthetic-"+i,name:"Sample Person"+suffix,
        }));
      }
      return batch;
    }));
  }
  request.mockImplementation(async()=>Response.json({results:[]}));
  const half=Math.floor(count/2);
  await run([...ids.slice(0,half+2),...ids.slice(half)]);
  for(let i=0;i<count*2+4 && (await auto()).state==="running";i++)await finish();
  expect(await auto()).toMatchObject({state:"done",total:count,completed:count,searches:count,missing:count,neither:count});
  expect(request).toHaveBeenCalledTimes(count);
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").first())).toBeNull();
  expect(await t.run(ctx=>ctx.db.query("outreachQueue").first())).toBeNull();
},240000);

test.each(["no Starter credentials", "the owner's own key set after it began"])("keyless Exa and zero-cost verification can complete a match with %s", async mode => {
  const { run, auto, finish, request } = await autoFixture();
  const late = mode !== "no Starter credentials";
  if (!late) vi.stubEnv("OUTREACH_EXA_STARTER_KEY", "");
  const rpc = (id: number, result: object) => Response.json({ jsonrpc: "2.0", id, result });
  request
    .mockResolvedValueOnce(rpc(1, { protocolVersion: "2025-06-18" }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(rpc(2, { tools: [{ name: "web_search_exa", inputSchema: { properties: { query: {} } } }] }))
    .mockResolvedValueOnce(rpc(3, { structuredContent: { results: [page()] } }));
  await run();
  if (late) vi.stubEnv("OUTREACH_EXA_KEY", "owner-key");
  await finish();
  expect(await auto()).toMatchObject({ state: "done", starter: false, searches: 1, screen: 1, emails: 1 });
  expect(request).toHaveBeenCalledTimes(5);
  expect(request.mock.calls.slice(0,4).every(([url]) => url === "https://mcp.exa.ai/mcp")).toBe(true);
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/never-use|harbor|79706/i);
});

test("age lookup works on an already enriched landowner, respects edits and can never start a paid lookup",async()=>{
  const {t,as,organizationId,owner,firm,request,finish,auto}=await autoFixture();
  await t.run(ctx=>ctx.db.patch(owner,{phones:[{type:"mobile",number:office,source:"example"}],emails:[{email,source:"example"}]}));
  const start=()=>as.mutation(api.freePass.start,{organizationId,title:"Synthetic birth year",automatic:true,includeAge:true,contactIds:[owner]});
  const read=async()=>(await as.query(api.outreach.contacts,{organizationId})).rows.find(r=>r.id===owner)?.ownerAge;
  const edit=(year:number|null,contactId=owner)=>as.mutation(api.outreach.setBirthYear,{organizationId,contactId,year,key:"owner"});
  request.mockResolvedValueOnce(Response.json({results:[page("Individual Owner was born in 1959. 1 Harbor Drive, Midland TX 79706")]}));
  await start();await finish();
  expect(await auto()).toMatchObject({state:"done",agesAdded:1,searches:1});
  expect(await read()).toMatchObject({year:1959,domain:"public.example"});
  await expect(edit(2023)).rejects.toThrow(/valid adult/);
  await expect(edit(1959,firm)).rejects.toThrow();
  await edit(1965);
  await start();await finish();
  expect((await read())?.year).toBe(1965);
  await edit(null);
  await start();await finish();
  expect(await read()).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
  await edit(1958);
  await t.run(ctx=>ctx.db.patch(owner,{name:"Another Owner"}));
  expect(await read()).toBeUndefined();
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").first())).toBeNull();
});

test("cross-list free checks reuse successful searches including misses and keep identity changes separate",async()=>{
  const { t, as, organizationId, owner, firm, request, finish, auto } = await autoFixture();
  await t.run(ctx => ctx.db.patch(owner,{ kinds:["commercial","investor"] }));
  const args = {organizationId, title:"Mixed lists", contactIds:[owner,firm,owner], automatic:true, includeAge:true, ageSources:true};
  const run = async () => { await as.mutation(api.freePass.start,args); await finish(); };
  await expect(as.mutation(api.freePass.start,{...args,automatic:false})).rejects.toThrow(/free-only/);
  request.mockImplementation(async()=>Response.json({results:[]}));
  await run();
  expect(await auto()).toMatchObject({total:2, skipped:1, searches:1, totalCents:0});
  await t.run(ctx=>ctx.db.patch(owner,{kinds:["commercial","investor","land"]}));
  await run();
  expect(await auto()).toMatchObject({searches:0,totalCents:0});
  expect(request).toHaveBeenCalledTimes(1);
  await t.run(ctx=>ctx.db.patch(owner,{name:"Other Person"}));
  await run();
  expect(request).toHaveBeenCalledTimes(2);
  for(const table of ["walletTransactions","outreachDncBatches","outreachQueue","outreachIndividualBatches"] as const)
    expect(await t.run(ctx=>ctx.db.query(table).first())).toBeNull();
});

async function investors(controlScheduler = false) {
  const f = await fixture(controlScheduler);
  const base = f.request.getMockImplementation()!;
  f.request.mockImplementation(async(url,init)=>{
    if (String(url).startsWith("https://mcp.exa.ai/")) vi.setSystemTime(Date.now()+2000);
    return base(url,init);
  });
  const { t, as, organizationId, userId, firm, owner } = f;
  const companyListId = await t.run(async ctx => {
    const id = await ctx.db.insert("outreachLists", {organizationId,title:"Investors",
      definition:{county:"Midland",who:"investor",companyOwned:true,minParcels:5},rowCount:2,done:0,truncated:false,
      createdBy:userId,createdAt:new Date().toISOString()});
    for (const contact of [firm,owner]) await ctx.db.patch(contact,{listIds:[id],kinds:["investor"],company,properties:5,
      person:{name,source:"roll"}, phones:[{number:office,source:"saved",type:"unknown"}],
      emails:[{email: contact===firm ? email : email.toUpperCase(),source:"saved"}]});
    return id;
  });
  const scope = {organizationId,companyListId};
  return {...f, companyListId, launch:()=>as.mutation(api.freePass.start,{...scope,contactIds:[firm,owner],title:"Investors"}),
    report:async()=>(await as.query(api.freePass.status,scope))!};
}

test("a scoped hold invalidates old timers, preserves saved checks and leaves land untouched", async () => {
  const { t, as, organizationId, companyListId, launch, request, start, status } = await investors(true);
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", companyListId);
  const land = await start();
  await as.mutation(api.freePass.control, { organizationId, passId: land, generation: 0, action: "stop" });
  const before = await status();
  const passId = await launch();
  const read = () => t.run(ctx => ctx.db.get(passId));
  const wake = Date.now() + 10000;
  await t.run(ctx => ctx.db.patch(passId, { state: "waiting", wake, waitReason: "limit" }));
  const prev = (await read())!;
  vi.advanceTimersByTime(10);
  const args = { expectedTotal: 2, expectedCounty: "Midland", observedAt: Date.now() };
  const hold = () => t.mutation(internal.freePass.pauseWaitingCompany, args);
  expect(await hold()).toEqual({ state: "stopped", changed: true });
  expect(await hold()).toEqual({ state: "stopped", changed: false });
  vi.advanceTimersByTime(15000);
  await t.mutation(internal.freePass.step, { passId, generation: prev.generation });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const after = (await read())!;
  expect(after).toMatchObject({ state: "stopped", generation: prev.generation + 1, savedChecks: prev.savedChecks, ids: prev.ids });
  expect(after.wake).toBeUndefined();
  expect(after.waitReason).toBeUndefined();
  expect(await status()).toEqual(before);
  expect(request).not.toHaveBeenCalled();
  for (const table of ["outreachQueue", "outreachDncBatches", "walletTransactions"] as const)
    expect(await t.run(ctx => ctx.db.query(table).first())).toBeNull();
});

test("operator hold rejects an unconfigured, newer, running, or mismatched company pass", async () => {
  const { t, companyListId, launch, request } = await investors(true);
  const passId = await launch();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  vi.setSystemTime(Date.now() + 10);
  const args = { expectedTotal: 2, expectedCounty: "Midland", observedAt: Date.now() };
  const hold = (patch: Partial<typeof args> = {}) => t.mutation(internal.freePass.pauseWaitingCompany, { ...args, ...patch });
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", "");
  await expect(hold()).rejects.toThrow(/list changed/);
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", companyListId);
  await expect(hold()).rejects.toThrow(/pass changed/);
  await t.run(ctx => ctx.db.patch(passId, { state: "waiting", wake: Date.now() + 1000 }));
  await expect(hold({ expectedCounty: "Ector" })).rejects.toThrow(/list changed/);
  await expect(hold({ expectedTotal: 3 })).rejects.toThrow(/pass changed/);
  await expect(hold({ observedAt: Date.now() - 1000 })).rejects.toThrow(/pass changed/);
  await t.run(ctx => ctx.db.patch(passId, { updated: Date.now() + 1 }));
  await expect(hold()).rejects.toThrow(/pass changed/);
  expect(await t.run(ctx => ctx.db.get(passId))).toMatchObject({ state: "waiting", generation: 0 });
  expect(request).not.toHaveBeenCalled();
  vi.clearAllTimers();
  vi.advanceTimersByTime(2000);
  expect(request).not.toHaveBeenCalled();
});

test("company checks share one free verdict, preserve the paused land pass and disable paid follow-up",async()=>{
  const {t,as,organizationId,firm,owner,start,status,launch,report,finish,request,read}=await investors();
  await start([firm]);
  const old=await status();
  await as.mutation(api.freePass.control,{organizationId,passId:old.passId,generation:old.generation,action:"stop"});
  await launch();
  await finish();
  expect(await status()).toMatchObject({passId:old.passId,state:"stopped"});
  const p=await report();
  expect(p).toMatchObject({total:2,completed:2,state:"done",savedChecks:{total:1,remaining:0,valid:1},totalCents:0});
  expect(request).toHaveBeenCalledTimes(1);
  const [url,options]=request.mock.calls[0];
  expect(String(url)).toBe("https://treg.to/call/treg.people.email.verify:free");
  expect(new Headers(options?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  expect((await read()).emails?.[0]).toMatchObject({verified:true,source:"saved"});
  expect((await t.run(ctx=>ctx.db.get(owner)))?.emails?.[0].verified).toBe(true);
  await expect(as.mutation(api.freePass.approve,{organizationId,passId:p.passId,generation:p.generation,mode:"missing",maxCents:1000})).rejects.toThrow(/free only/);
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("free verification caps preserve the addresses and defer without fallback",async()=>{
  const {request,launch,finish,report,read}=await investors();
  request.mockResolvedValueOnce(new Response("",{status:429}));
  await launch();
  await finish();
  expect(await report()).toMatchObject({state:"waiting",savedChecks:{valid:0,invalid:0,remaining:1,attempts:1}});
  expect((await read()).emails).toEqual([{email,source:"saved"}]);
  expect(request).toHaveBeenCalledTimes(1);
});

test("company pass rejects nonmembers and skips excluded contacts even for a shared email",async()=>{
  const {t,owner,launch,finish,report}=await investors();
  await t.run(ctx=>ctx.db.patch(owner,{status:"skip"}));
  await launch();
  await finish();
  expect(await report()).toMatchObject({skipped:1,savedChecks:{valid:1}});
  expect((await t.run(ctx=>ctx.db.get(owner)))?.emails?.[0].verified).toBeUndefined();
  await t.run(ctx=>ctx.db.patch(owner,{listIds:[]}));
  await expect(launch()).rejects.toThrow(/selected company list/);
});

test("a single network failure defers only that address and gives each owner a turn before alternates",async()=>{
  const {t,firm,owner,request,launch,finish,report}=await investors();
  await t.run(async ctx=>{
    await ctx.db.patch(firm,{emails:[{email,source:"saved"},{email:"alternate@"+host,source:"saved"}]});
    await ctx.db.patch(owner,{emails:[{email:"other@"+host,source:"saved"}]});
  });
  request.mockRejectedValueOnce(new Error("offline"));
  await launch();
  await finish();
  expect(request.mock.calls.map(([,opt])=>JSON.parse(String(opt?.body)).email)).toEqual([email,"other@"+host,"alternate@"+host]);
  expect(await report()).toMatchObject({state:"waiting",savedChecks:{valid:2,invalid:0,remaining:1,attempts:3}});
});

function enableDirect() {
  vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS","emailvalidation,bouncelayer,zerobounce,reoon");
  vi.stubEnv("EMAIL_VALIDATION_FREE_API_KEY","ev-free");
  vi.stubEnv("BOUNCELAYER_FREE_API_KEY","bl-free");
  vi.stubEnv("ZEROBOUNCE_FREE_API_KEY","zb-free");
  vi.stubEnv("REOON_FREE_API_KEY","re-free");
}
const evBalance = (n=500)=>({balance:n,debt:0,pending:0,lots:n?[{remaining:n}]:[]});
const blBalance = {success:true,plan_tier:"free",free_monthly_credits:300,credits_used_this_month:0,credit_balance:300};
const reBalance = {api_status:"active",status:"success",remaining_daily_credits:20,remaining_instant_credits:100};
const evHit = {email,status:"valid",action:"send",reason:"accepted",catch_all_domain:false,disposable:false,mx_found:true};
const services = ["api.email-validation.org","api.bouncelayer.com","api.zerobounce.net","emailverifier.reoon.com"];
const samples = [
  {id:"emailvalidation",balance:evBalance(),hit:evHit},
  {id:"bouncelayer",balance:blBalance,hit:{success:true,result:{email,status:"valid",is_valid:true,smtp_checked:true,is_disposable:false,is_catch_all:false}}},
  {id:"zerobounce",balance:{Credits:"100"},hit:{address:email,status:"valid"}},
  {id:"reoon",balance:reBalance,hit:{email,verification_mode:"power",status:"safe",is_safe_to_send:true,is_deliverable:true,is_catch_all:false,is_spamtrap:false,is_disposable:false}},
];

test.each(samples)("free $id checks the balance before a single verification and never needs Treg",async sample=>{
  const {t,launch,finish,report,request,read}=await investors();
  enableDirect();
  vi.stubEnv("TREG_TOKEN","");
  const i=samples.indexOf(sample);
  for(let j=0;j<i;j++)request.mockResolvedValueOnce(new Response(null,{status:429}));
  request.mockResolvedValueOnce(Response.json(sample.balance)).mockResolvedValueOnce(Response.json(sample.hit));
  await launch();await finish();
  const p=await report();
  expect(p).toMatchObject({state:"done",savedChecks:{total:1,valid:1,byVerifier:{[sample.id]:1}},totalCents:0});
  expect((await read()).emails?.[0].verified).toBe(true);
  expect(request.mock.calls.map(([url])=>new URL(String(url)).hostname)).toEqual([...services.slice(0,i+1),services[i]]);
  for(const [url,init] of request.mock.calls) {
    expect(init?.redirect).toBe("error");
    expect(String(url)).not.toContain("mock");
  }
  expect(JSON.stringify(request.mock.calls.slice(0,-1))).not.toContain(email);
  expect(JSON.stringify(p)).not.toContain("-free");
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").collect())).toEqual([]);
  expect(await t.run(ctx=>ctx.db.query("outreachQueue").collect())).toEqual([]);
});

test("bad balances or paid tiers fail closed to zero-cost Treg without disclosing an address to a direct provider",async()=>{
  const {request,launch,finish,report}=await investors();
  enableDirect();
  for (const data of [evBalance(501),{...blBalance,plan_tier:"growth"},{Credits:"-1"},{...reBalance,remaining_instant_credits:101}])
    request.mockResolvedValueOnce(Response.json(data));
  await launch();await finish();
  expect(request).toHaveBeenCalledTimes(5);
  expect(String(request.mock.calls[4][0])).toMatch(/treg.people.email.verify:free$/);
  expect((await report()).savedChecks).toMatchObject({byVerifier:{treg:1}});
  expect(JSON.stringify(request.mock.calls.slice(0,4))).not.toContain(email);
});

test("API keys alone cannot enable the direct routes, even when a paid key is copied",async()=>{
  const {as,organizationId,request}=await investors();
  enableDirect();
  vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS","zerobounce");
  vi.stubEnv("ZEROBOUNCE_FREE_API_KEY","mock");
  const status=await as.action(api.freePass.checkBalances,{organizationId});
  expect(status.every(r=>r.status==="Not enabled")).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

test("balance diagnostics are admin-only, send no contacts and do not start any pass",async()=>{
  const {t,as,organizationId,request,report}=await investors();
  enableDirect();
  const outsider=await signUp(t,"outsider@test.example");
  await expect(outsider.as.action(api.freePass.checkBalances,{organizationId})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  for(const x of samples)request.mockResolvedValueOnce(Response.json(x.balance));
  const b=await as.action(api.freePass.checkBalances,{organizationId});
  expect(b.map(x=>x.status)).toEqual(["500 credits left","300 credits left","100 credits left","20 daily · 100 instant"]);
  expect(JSON.stringify(b)).not.toContain("-free");
  expect(JSON.stringify(request.mock.calls)).not.toContain(email);
  expect(await report()).toBeNull();
});

test("one provider lease per account, and local budget persists across passes",async()=>{
  const {t}=await investors();
  enableDirect();
  const args={id:"zerobounce" as const};
  const slot=await t.mutation(internal.freePass.verifierLease,args);
  expect(slot).toBeTruthy();
  expect(await t.mutation(internal.freePass.verifierLease,args)).toBeNull();
  const lease=slot!.lease;
  expect(await t.mutation(internal.freePass.reserveCheck,{...args,lease:lease-1,remaining:90})).toBe(false);
  expect(await t.mutation(internal.freePass.reserveCheck,{...args,lease,remaining:90})).toBe(true);
  await t.mutation(internal.freePass.releaseVerifier,{...args,lease,ok:true});
  await t.run(async ctx=>{
    const r=(await ctx.db.query("outreachFreeVerifierUsage").unique())!;
    expect(r.used).toBe(1);
    await ctx.db.patch(r._id,{used:100});
  });
  expect(await t.mutation(internal.freePass.verifierLease,args)).toBeNull();
});

test("a free-only waiting pass can resume just its saved inboxes with a newly enabled verifier",async()=>{
  const {request,as,organizationId,launch,finish,report}=await investors();
  request.mockResolvedValueOnce(new Response(null,{status:429}));
  await launch();await finish();
  const p=await report();
  expect(p).toMatchObject({state:"waiting",completed:0});
  enableDirect();
  request.mockResolvedValueOnce(Response.json(evBalance())).mockResolvedValueOnce(Response.json(evHit));
  await as.mutation(api.freePass.control,{organizationId,passId:p.passId,generation:p.generation,action:"resume"});
  await finish();
  expect(await report()).toMatchObject({state:"done",savedChecks:{unsure:0,valid:1,remaining:0}});
  expect(request).toHaveBeenCalledTimes(3);
});

test("a mismatched response never marks the address valid, and an invalid answer stops fallback",async()=>{
  const {request,launch,finish,read,report}=await investors();
  enableDirect();
  for(const r of [evBalance(),{...evHit,email:"wrong@"+host},blBalance,{success:true,result:{email,status:"invalid"}}])
    request.mockResolvedValueOnce(Response.json(r));
  await launch();await finish();
  expect((await read()).emails?.[0]).toMatchObject({email,verified:false});
  expect((await report()).savedChecks).toMatchObject({valid:0,invalid:1,byVerifier:{bouncelayer:1}});
  expect(request.mock.calls.filter(([u])=>String(u).includes("verify/single") || String(u).includes("email.verify"))).toHaveLength(1);
});

test("new company emails are verified before Treg, and provider attribution is preserved",async()=>{
  const {start,finish,read,request,firm}=await fixture();
  enableDirect();
  const mock=request.getMockImplementation()!;
  request.mockImplementation(async(url,options)=>{
    if(String(url).endsWith("/v1/credits"))return Response.json(evBalance());
    if(String(url).endsWith("/v1/validate"))return Response.json(evHit);
    return mock(url,options);
  });
  await start([firm]);await finish();
  expect((await read()).enrichment?.email.tries).toContainEqual(expect.objectContaining({source:"emailvalidation-verify"}));
  expect(request.mock.calls.some(([url])=>String(url).includes("people.email.verify"))).toBe(false);
});

test("individual discoveries use the same free verification order without Treg",async()=>{
  const {run,auto,request,finish}=await autoFixture();
  enableDirect();
  vi.stubEnv("TREG_TOKEN","");
  request.mockResolvedValueOnce(Response.json({results:[page()]}))
    .mockResolvedValueOnce(Response.json(evBalance(100)))
    .mockResolvedValueOnce(Response.json({...evHit,email:"individual.owner@example.com"}));
  await run(); await finish();
  expect(await auto()).toMatchObject({state:"done",emails:1});
  expect(request).toHaveBeenCalledTimes(3);
});

test("a dedicated agent account recognizes the 25-credit grant without trusting arbitrary balances",async()=>{
  const {as,organizationId,request}=await investors();
  vi.stubEnv("BOUNCELAYER_FREE_API_KEY","bl-direct");
  vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS","bouncelayer");
  async function reported(data:object) {
    request.mockResolvedValueOnce(Response.json(data));
    return (await as.action(api.freePass.checkBalances,{organizationId}))[1].status;
  }
  const grant={balance:25,lifetime_used:0};
  expect(await reported(grant)).toContain("unavailable");
  vi.stubEnv("BOUNCELAYER_CLAIM_URL","https://bouncelayer.com/claim/example");
  expect(await reported(grant)).toBe("25 credits left");
  expect(await reported({balance:12,lifetime_used:13})).toBe("12 credits left");
  expect(await reported({balance:0,lifetime_used:25})).toBe("0 credits left");
  expect(await reported({balance:275,lifetime_used:25})).toBe("275 credits left");
  for (const unsafe of [{...grant,plan_tier:"paid"},{...grant,balance:26},{...grant,balance:-1},
      {balance:15},{balance:"25",lifetime_used:0},{balance:2000,lifetime_used:0}]) {
    expect(await reported(unsafe)).toContain("unavailable");
  }
});

test("revisit uses the saved manager only for gaps and preserves saved verdicts and the other company",async()=>{
  const {t,organizationId,companyListId,firm,owner,launch,finish,report,request,read}=await investors();
  await launch(); await finish();
  const p=await report();
  const complete=await t.run(ctx=>ctx.db.get(owner));
  await t.run(async ctx=>{
    for(const contactId of [firm,owner]) await ctx.db.insert("outreachMembers",{organizationId,listId:companyListId,contactId});
    await ctx.db.patch(p.passId,{state:"waiting"});
    await ctx.db.patch(firm,{emails:[{email:"old@"+host,source:"saved",checked:"unknown"}],
      phones:[{number:"4325550199",source:"saved",dnc:true,type:"unknown"}]});
  });
  const args={organizationId,companyListId,passId:p.passId,generation:p.generation,expectedTotal:2};
  await expect(t.mutation(internal.freePass.revisitCompany,{...args,expectedTotal:3})).rejects.toThrow();
  request.mockClear();
  await t.mutation(internal.freePass.revisitCompany,args);
  await expect(t.mutation(internal.freePass.revisitCompany,args)).rejects.toThrow();
  await finish();
  expect(await report()).toMatchObject({state:"done",completed:2,managerSearches:1,emails:1,screen:1,savedChecks:p.savedChecks,totalCents:0});
  expect((await read()).emails).toMatchObject([{email,verified:true},{email:"old@"+host,checked:"unknown"}]);
  expect((await read()).phones).toEqual([expect.objectContaining({dnc:true})]);
  expect(await t.run(ctx=>ctx.db.get(owner))).toEqual(complete);
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").first())).toBeNull();
  expect(await t.run(ctx=>ctx.db.query("outreachDncBatches").first())).toBeNull();
  expect(request.mock.calls.every(([url])=>String(url).startsWith("https://mcp.exa.ai/")||String(url).endsWith(":free")||String(url).includes(":free?"))).toBe(true);
});

test("an inconclusive named email and a rejected phone do not stop independent fallbacks",async()=>{
  const queries:string[]=[], checks:string[]=[];
  const result=await freeCompany({...freeArgs,token:undefined,byField:true,
    input:{...freeArgs.input,person:{name:"Reyes, Dana",source:"roll"}},
    phone:{number:"4325550199",source:"saved",type:"unknown"},
    acceptPhone:async n=>n===office,
    search:async q=>{
      queries.push(q);
      return [{url:"https://mesaridge.com",title:company,text:"Midland TX\nOwner: Dana Reyes\nOffice: "+office+"\ndana.reyes@mesaridge.com info@mesaridge.com"}];
    },
    verify:async address=>{checks.push(address);return {verdict:checks.length===1?"unsure":"valid"};}
  });
  expect(queries).toEqual([expect.stringContaining('"Dana Reyes"')]);
  expect(checks).toEqual(["dana.reyes@mesaridge.com","info@mesaridge.com"]);
  expect(result).toMatchObject({usedName:true,email:{email:checks[1],verified:true},phone:{number:office},retry:false});
});

test("a shortened website must corroborate the right officer and city",async()=>{
  for(const text of ["Midland TX\nOwner: Erin Smith","Austin TX\nOwner: Dana Reyes","Midland TX\nOwner: Dana Reyes\nOwner: Erin Smith"]){
    const result=await freeCompany({...freeArgs,byField:true,token:undefined,input:{...freeArgs.input,person:{name,source:"roll"}},
      search:async()=>[{url:"https://mesaridge.com",title:company,text:text+"\nOffice: "+office}]});
    expect(result.phone).toBeUndefined();
  }
});

test("with a confirmed domain the manager lookup asks only for a missing email through free routes",async()=>{
  const request=vi.fn<typeof fetch>(async (url,init)=>{
    if(String(url).endsWith("people.email.find:free")){
      expect(JSON.parse(String(init?.body))).toMatchObject({domain:host,full_name:name});
      return Response.json({_treg:{served_by:"demo",outcome:"hit",charged_micro:0,domain_match:true},output:{email:"dana@"+host}},{headers});
    }
    return hit({});
  });
  const result=await freeCompany({...freeArgs,byField:true,needPhone:false,input:{...freeArgs.input,person:{name,source:"roll"}},
    search:async()=>[{url:"https://"+host,title:company,text:"Midland TX"}],verify:async()=>({verdict:"valid"})},request);
  expect(result.email).toMatchObject({email:"dana@"+host,verified:true});
  for(const [url,init] of request.mock.calls){
    expect(String(url)).toMatch(/:free$/);
    expect(String(url)).not.toContain("phone");
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  }
});

test("a capped keyless company search shares the dedicated Starter cap and ignores general keys",async()=>{
  const {t,firm,owner,request,launch,finish,report}=await investors();
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY","true");
  vi.stubEnv("OUTREACH_EXA_STARTER_KEY","dedicated");
  vi.stubEnv("EXA_API_KEY","never-use");
  await t.run(async ctx=>{
    for (const id of [firm,owner]) await ctx.db.patch(id,{emails:[]});
    await ctx.db.insert("outreachLiteUsage",{month:"2026-11",reserved:2499});
  });
  const base=request.getMockImplementation()!;
  request.mockImplementation(async(url,init)=>{
    if(String(url).startsWith("https://mcp.exa.ai/")) return new Response(null,{status:429});
    if(String(url)==="https://api.exa.ai/search") return Response.json({results:[{url:"https://"+host,title:company,highlights:["Midland TX",email]}]});
    return base(url,init);
  });
  await launch();await finish();
  expect(await report()).toMatchObject({starter:true,searches:1,emails:2,totalCents:0});
  const paidOrLite=request.mock.calls.filter(([url])=>String(url).includes("api.exa.ai"));
  expect(paidOrLite).toHaveLength(1);
  expect(new Headers(paidOrLite[0][1]?.headers).get("x-api-key")).toBe("dedicated");
  expect(JSON.parse(String(paidOrLite[0][1]?.body))).toMatchObject({type:"lite",query:expect.stringContaining(name)});
  expect((await t.run(ctx=>ctx.db.query("outreachLiteUsage").unique()))?.reserved).toBe(2500);
});

test("new Starter capacity gives previously deferred companies one search turn without replaying capped providers",async()=>{
  const {t,firm,owner,request,launch,finish,report}=await investors();
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY","true");
  vi.stubEnv("OUTREACH_EXA_STARTER_KEY","dedicated");
  await t.run(async ctx=>{
    for(const id of [firm,owner]) await ctx.db.patch(id,{emails:[]});
  });
  await launch();
  const p=await report();
  await t.run(ctx=>ctx.db.patch(p.passId,{cursor:1,deferred:[firm]}));
  const base=request.getMockImplementation()!;
  request.mockImplementation(async(url,init)=>{
    if(String(url).startsWith("https://mcp.exa.ai/")) return new Response(null,{status:429});
    if(String(url)==="https://api.exa.ai/search") return Response.json({results:[{url:"https://"+host,title:company,highlights:["Midland TX",email]}]});
    return base(url,init);
  });
  await finish();
  expect(await report()).toMatchObject({state:"done",completed:2,searches:2,emails:2,totalCents:0});
  expect(request.mock.calls.filter(([u])=>String(u).includes("treg.to")&&!String(u).endsWith("verify:free"))).toHaveLength(0);
});

test("whole portfolio uses the last parcel beyond the first page and excludes third parties and retired sites",async()=>{
  const {t,as,organizationId,companyListId,firm,owner,launch,finish,report,read}=await investors();
  await t.run(async ctx=>{
    await ctx.db.patch(owner,{status:"skip"});
    await ctx.db.patch(firm,{emails:[],phones:[]});
    const at=new Date().toISOString();
    for(let i=0;i<85;i++){
      const addressKey=i+" MAIN ST";
      await ctx.db.insert("parcels",{county:"Midland",cadId:String(i),useCode:"C",siteAddress:addressKey,addressKey,
        owner:company,ownerKey:"firm",mailing,ownerOccupied:false,companyOwned:true,importedAt:at,retiredAt:i===2?at:undefined});
      if([1,2,84].includes(i))await ctx.db.insert("permits",{source:"city",permitNumber:String(i),name:"Permit",addressKey,
        county:"Midland",city:"Midland",appliedAt:at,importedAt:at,trades:[],contacts:[
          {role:i===1?"Contractor":"Owner",company,email:i===84?email:"wrong@"+host,phone:i===84?office:"4325550199"}]});
    }
  });
  await launch();await finish();
  const p=await report();
  expect(p).toMatchObject({state:"done",totalCents:0,emails:1,screen:1,stats:{parcels:85,addresses:84,permits:2,ownerMatches:1}});
  expect((await read()).emails?.[0]).toMatchObject({email,verified:true});
  expect((await read()).phones).toEqual([]);
  const review=await as.query(api.freePass.fieldReview,{organizationId,companyListId,contactId:firm});
  expect(review?.stats["held-portfolio-permits"]).toBe(1);
  expect(JSON.stringify([p,review])).not.toContain(office);
  expect(await t.run(ctx=>ctx.db.query("outreachDncBatches").first())).toBeNull();
  expect(await t.run(ctx=>ctx.db.query("walletTransactions").first())).toBeNull();
});

test("deduplicate inconclusive rechecks after alternatives, never retry invalid, no paid unlock",async()=>{
  const {t,firm,owner,launch,request,finish,report,read}=await investors();
  await t.run(async ctx=>{
    for(const id of [firm,owner])await ctx.db.patch(id,{emails:[{email,source:"saved",checked:"unknown"},{email:"bad@"+host,verified:false,source:"saved"}]});
  });
  await launch();await finish();
  const p=await report();
  expect(p).toMatchObject({state:"done",totalCents:0,rechecks:{total:1,remaining:0,valid:1},emails:2,noEmail:0});
  expect((await read()).emails?.[0].verified).toBe(true);
  const calls=request.mock.calls.filter(([url])=>String(url).includes("people.email.verify"));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(String(calls[0][1]?.body)).email).toBe(email);
  expect(JSON.stringify(request.mock.calls)).not.toContain("bad@");
});

test("inconclusive recheck on a limited account retains its own position without reopening discovery",async()=>{
  const {t,firm,owner,launch,request,finish,report}=await investors();
  await t.run(async ctx=>{
    await ctx.db.patch(owner,{status:"skip"});
    await ctx.db.patch(firm,{emails:[{email,source:"saved",checked:"unknown"}]});
  });
  const mock=request.getMockImplementation()!;
  request.mockImplementation(async(u,init)=>String(u).endsWith("people.email.verify:free")?new Response(null,{status:429}):mock(u,init));
  await launch(); await finish();
  expect(await report()).toMatchObject({state:"waiting",rechecks:{total:1,valid:0,remaining:1},totalCents:0});
});
test("prioritize only named investor gaps, preserve the free retry time and held candidates, deduplicate searches and verify once", async () => {
  const { t, organizationId, companyListId, firm, owner, launch, finish, report, request, read } = await investors();
  await launch();
  await finish();
  const old = await report();
  const wake = Date.now() + 86400000;
  const person = { name, source: "roll", address: "14 Pine Road, Big Spring, TX, 79720" };
  const pending = "maybe@" + host;
  await t.run(async (ctx) => {
    for (const contactId of [firm, owner]) {
      await ctx.db.insert("outreachMembers", { organizationId, listId: companyListId, contactId });
      await ctx.db.patch(contactId, {
        phones: [],
        person,
        emails: [{ email: pending, source: "saved", checked: "unknown" }],
      });
    }
    const p = (await ctx.db.get(old.passId))!;
    await ctx.db.patch(p._id, {
      state: "waiting",
      ids: [owner, firm],
      cursor: 0,
      round: 1,
      wake,
      waitReason: "Waiting for free email verification",
      savedChecks: { ...p.savedChecks!, queue: [{ email: pending, contacts: [firm, owner], recheck: true }] },
      rechecks: { total: 1, valid: 0, invalid: 0, unsure: 0, skipped: 0 },
    });
  });
  const args = {
    organizationId,
    companyListId,
    passId: old.passId,
    generation: old.generation,
    cycle: old.cycle!,
    expectedTotal: 2,
    expectedRows: 2,
    expectedNames: 1,
  };
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY", "true");
  vi.stubEnv("OUTREACH_EXA_STARTER_KEY", "dedicated");
  request.mockClear();
  request.mockImplementation(async (url, init) => {
    if (String(url).startsWith("https://mcp.exa.ai/")) return new Response(null, { status: 429 });
    if (String(url) === "https://api.exa.ai/search") {
      const { query } = JSON.parse(String(init?.body));
      if (query.includes("Pine") || query.includes("79720")) throw new Error("Street was sent");
      return Response.json({
        results: [
          {
            url: "https://directory.example",
            title: "Dana Reyes",
            highlights: ["Dana Reyes 14 Pine Rd Big Spring TX (432) 555-0183 dreyes@gmail.com"],
          },
        ],
      });
    }
    if (String(url).endsWith("treg.people.email.verify:free")) return verify();
    throw Error("Unexpected call");
  });
  await expect(t.mutation(internal.freePass.prioritizeOfficers, { ...args, expectedNames: 2 })).rejects.toThrow();
  await t.mutation(internal.freePass.prioritizeOfficers, args);
  await expect(t.mutation(internal.freePass.prioritizeOfficers, args)).rejects.toThrow();
  await finish();
  const p = await report();
  expect(p).toMatchObject({
    state: "waiting",
    wake,
    cycle: old.cycle,
    totalCents: 0,
    emails: 2,
    stats: { officerRows: 2, officerNames: 1, officerReuse: 3, officerHeld: 2, officerVerified: 2 },
    rechecks: { remaining: 1 },
    savedChecks: old.savedChecks,
  });
  expect(request.mock.calls.filter(([u]) => String(u).includes("api.exa.ai"))).toHaveLength(3);
  expect(request.mock.calls.filter(([u]) => String(u).includes("treg.to"))).toHaveLength(1);
  expect(request.mock.calls.filter(([u]) => String(u).includes("zerobounce"))).toHaveLength(0);
  expect((await read()).phones).toEqual([]);
  expect((await read()).emails?.[0]).toMatchObject({ verified: true, email: "dreyes@gmail.com" });
  expect(JSON.stringify(p)).not.toMatch(/4325550183|dreyes|Pine/);
  expect((await t.run((ctx) => ctx.db.query("outreachFreeCandidates").collect())).map((x) => x.phone?.number)).toEqual([
    office,
    office,
  ]);
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").first())).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("outreachDncBatches").first())).toBeNull();
});

test("a fresh company pass checks the person before company fallback, retaining a pending email at the free cap", async () => {
  const { t, as, organizationId, companyListId, firm, owner, request, finish, report, read } = await investors();
  vi.stubEnv("OUTREACH_EXA_STARTER_ONLY", "true");
  vi.stubEnv("OUTREACH_EXA_STARTER_KEY", "dedicated");
  await t.run(async (ctx) => {
    await ctx.db.patch(firm, {
      phones: [],
      emails: [],
      person: { name, source: "roll", address: "14 Pine Road, Big Spring, TX, 79720" },
    });
    await ctx.db.patch(owner, { status: "skip" });
  });
  request.mockImplementation(async (url) => {
    if (String(url).startsWith("https://mcp.exa.ai/")) return new Response(null, { status: 429 });
    if (String(url) === "https://api.exa.ai/search")
      return Response.json({
        results: [
          {
            url: "https://directory.example",
            title: name,
            highlights: ["Dana Reyes 14 Pine Rd Big Spring TX (432) 555-0183 dreyes@gmail.com"],
          },
        ],
      });
    return new Response(null, { status: 429 });
  });
  await as.mutation(api.freePass.start, {
    organizationId,
    companyListId,
    contactIds: [firm, owner],
    title: "People",
    peopleFirst: true,
  });
  await finish();
  expect(await report()).toMatchObject({
    state: "waiting",
    totalCents: 0,
    emails: 0,
    stats: { officerTotal: 1, officerHeld: 1, officerPending: 1 },
  });
  expect(await t.run((ctx) => ctx.db.query("outreachFreeCandidates").unique())).toMatchObject({
    phone: { number: office },
    pending: { email: "dreyes@gmail.com" },
  });
  expect((await read()).emails).toEqual([]);
  expect(request.mock.calls.filter(([u]) => String(u).includes("treg.to"))).toHaveLength(1);
});

const oceanBase = "https://api.leadocean.io/v1/";
const freeAccount = {
  account: { email: "secret@example.com", plan: "Free", suspended: false, fairUse: false },
  records: { ceiling: 1000, used: 0, remaining: 1000, whenOver: "refused", addOn: 0, overLimit: false },
  testPack: null,
  key: { scopes: ["search", "enrich"] },
};
const oceanPerson = {
  profile_data: { profile_full_name: name, profile_address: { city: "Midland", state: "TX", country_code: "US" } },
  meta: { source_ids: { person_id: "12000000000000000001" } },
  contact_data: {
    contact_current_experiences: [{ company_name: company, job_title: "Owner" }],
    has_email: true,
    has_phone: true,
  },
};
const namedEmail = "dana.reyes@" + host;

async function oceanFixture(waiting = true) {
  const f = await investors();
  const { t, as, organizationId, companyListId, firm, owner, launch, finish, report, request } = f;
  await launch();
  await finish();
  const p = await report();
  const scope = { organizationId, companyListId };
  const wake = Date.now() + 86400000;
  await t.run(async (ctx) => {
    for (const contactId of [firm, owner]) {
      await ctx.db.insert("outreachMembers", { organizationId, listId: companyListId, contactId });
      await ctx.db.patch(contactId, {
        phones: [],
        emails: [],
        person: { name, source: "roll", address: "14 Pine Rd, Midland, TX 79706" },
      });
    }
    await ctx.db.patch(p.passId, {
      stats: { officerNames: 1, officerTotal: 2, officerRows: 2 },
      emails: 0,
      state: waiting ? "waiting" : "done",
      wake: waiting ? wake : undefined,
      ids: waiting ? [owner] : [owner, firm],
      cursor: waiting ? 0 : 2,
      round: 1,
      missing: waiting ? [firm] : [firm, owner],
      noEmail: waiting ? 1 : 2,
      neither: waiting ? 1 : 2,
      missingCompanies: waiting ? 1 : 2,
      waitReason: waiting ? "Waiting for free discovery capacity" : undefined,
    });
  });
  vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
  vi.stubEnv("LEADOCEAN_FREE_API_KEY", "test-key");
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", companyListId);
  request.mockClear();
  const respond = async (url: RequestInfo | URL, options?: RequestInit) => {
    vi.setSystemTime(Date.now() + 500);
    switch (String(url)) {
      case oceanBase + "account":
        return Response.json({ success: true, data: freeAccount });
      case oceanBase + "people/search":
        if (JSON.parse(String(options?.body)).count === true) return Response.json({data: [], meta: { countOnly: true, total: 1 }});
        return Response.json({ success: true, meta: {}, data: [oceanPerson] });
      case oceanBase + "people/enrich":
        return Response.json({
          success: true,
          data: {
            ...oceanPerson,
            contact_data: {
              ...oceanPerson.contact_data,
              contact_emails: [{ type: "work", email: namedEmail, status: "verified" }],
              contact_phones: [{ type: "mobile", phone: office }],
            },
          },
        });
      case "https://treg.to/call/treg.people.email.verify:free":
        return verify();
      default:
        throw new Error("Unexpected provider");
    }
  };
  request.mockImplementation(respond);
  return {
    ...f,
    scope,
    wake,
    respond,
    check: () => as.action(api.freePass.checkLeadOcean, scope),
    run: (pass = p) =>
      as.mutation(api.freePass.runLeadOcean, { ...scope, passId: pass.passId, generation: pass.generation }),
  };
}

test("LeadOcean preflight checks only this list's admin and Free allowance without revealing key, contact or account details", async () => {
  const { t, check, report, run, scope, request, companyListId } = await oceanFixture();
  await expect(t.action(api.freePass.checkLeadOcean, scope)).rejects.toThrow();
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", "a different list");
  expect((await report()).leadOcean).toBeUndefined();
  await expect(check()).rejects.toThrow();
  await expect(run()).rejects.toThrow();
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", companyListId);
  expect(request).not.toHaveBeenCalled();
  expect(await check()).toEqual({ ok: true, message: "Free plan confirmed.", remaining: 1000 });
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe(oceanBase + "account");
  expect(options?.body).toBeUndefined();
  expect(options?.redirect).toBe("error");
  expect(new Headers(options?.headers).get("x-api-key")).toBe("test-key");
  expect(JSON.stringify(await report())).not.toMatch(/test-key|secret@|Pine Rd|Dana/);
});

test("add LeadOcean once to a waiting full investor pass, reusing searches and protecting previous totals and paused land", async () => {
  const { t, as, start, status, report, read, run, finish, request, firm, organizationId, wake } = await oceanFixture();
  await start([firm]);
  const land = await status();
  await as.mutation(api.freePass.control, {
    organizationId,
    passId: land.passId,
    generation: land.generation,
    action: "stop",
  });
  const before = await report();
  expect(before.leadOcean).toMatchObject({ configured: true, available: true, running: false });
  await run();
  await expect(run()).rejects.toThrow();
  await finish();
  const after = await report();
  expect(after).toMatchObject({
    wake,
    state: "waiting",
    cycle: before.cycle,
    savedChecks: before.savedChecks,
    emails: 2,
    totalCents: 0,
    screened: 0,
    submitted: 0,
    leadOcean: { available: false, running: false },
    stats: {
      officerRows: 2,
      oceanTotal: 2,
      oceanNames: 1,
      oceanRows: 2,
      oceanSearches: 1,
      oceanEnriched: 1,
      oceanReserved: 2,
      oceanReturned: 1,
      oceanCounts: 1,
      oceanConfirmed: 2,
      oceanReasonEmployer: 2,
      oceanReuse: 1,
      oceanHeld: 2,
      oceanVerified: 2,
    },
  });
  await expect(run(after)).rejects.toThrow();
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    oceanBase + "account",
    oceanBase + "people/search",
    oceanBase + "account",
    oceanBase + "people/search",
    oceanBase + "account",
    oceanBase + "people/enrich",
    "https://treg.to/call/treg.people.email.verify:free",
  ]);
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
    q: name,
    country: ["US"],
    city: ["midland"],
    limit: 1,
    count: true,
  });
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
    q: name, country: ["US"], city: ["midland"], limit: 1,
  });
  expect(JSON.parse(String(request.mock.calls[5][1]?.body))).toEqual({
    person_id: "12000000000000000001",
    reveal_email: true,
  });
  expect(JSON.stringify(after)).not.toMatch(/test-key|secret@|Pine Rd|Dana|4325550183|mesaridgeland/);
  expect(await read()).toMatchObject({
    phones: [],
    emails: [{ email: namedEmail, verified: true, source: "LeadOcean" }],
  });
  expect((await t.run((ctx) => ctx.db.query("outreachFreeCandidates").collect())).map((r) => r.phone?.number)).toEqual([
    office,
    office,
  ]);
  expect(await status()).toMatchObject({ state: "stopped", passId: land.passId });
  for (const table of ["walletTransactions", "outreachDncBatches", "outreachQueue"] as const)
    expect(await t.run((ctx) => ctx.db.query(table).first())).toBeNull();
});

test("a refused LeadOcean plan stops before any person search, preserves done results and supports explicit continuation", async () => {
  const { request, run, report, finish, read } = await oceanFixture(false);
  request.mockResolvedValueOnce(Response.json({ ...freeAccount, account: { ...freeAccount.account, plan: "Solo" } }));
  await run();
  await finish();
  const blocked = await report();
  expect(request).toHaveBeenCalledTimes(1);
  expect(blocked).toMatchObject({
    state: "done",
    emails: 0,
    stats: { oceanError: 1 },
    leadOcean: { available: true, reason: expect.stringMatching(/Free account/) },
  });
  expect((await read()).emails).toEqual([]);
  await run(blocked);
  await finish();
  expect(await report()).toMatchObject({
    state: "done",
    missing: 0,
    noEmail: 0,
    neither: 0,
    screen: 2,
    emails: 2,
    stats: { oceanVerified: 2, oceanRows: 2 },
  });
});

test("fresh company passes use LeadOcean only for open fields before public fallback and never trust its email verdict", async () => {
  const { t, as, firm, owner, scope, request, respond, finish, read, report } = await oceanFixture(false);
  await t.run(async (ctx) => {
    await ctx.db.patch(firm, { phones: [{ number: office, type: "mobile", source: "prior" }] });
    await ctx.db.patch(owner, { status: "skip" });
  });
  request.mockImplementation(async (url, options) =>
    String(url).includes("treg.to") ? new Response("", { status: 429 }) : respond(url, options),
  );
  await as.mutation(api.freePass.start, { ...scope, contactIds: [firm, owner], peopleFirst: true, title: "Investors" });
  await finish();
  expect((await read()).emails).toEqual([]);
  expect(await report()).toMatchObject({
    stats: { oceanPending: 1, oceanSearches: 1, officerPending: 1 },
    totalCents: 0,
  });
  const held = await t.run((ctx) => ctx.db.query("outreachFreeCandidates").unique());
  expect(held?.pending?.email).toBe(namedEmail);
  expect(held?.phone).toBeUndefined();
  expect(request.mock.calls.filter(([url]) => /exa\.ai|zerobounce/.test(String(url)))).toHaveLength(0);
});

test("the legacy zero-reveal pass needs explicit improved consent once, keeps budget and separates private diagnostics", async () => {
  const { t, as, scope, run, request, report, finish, firm } = await oceanFixture(false);
  const before = await report();
  await t.run(async (ctx) =>
    ctx.db.patch(before.passId, {
      stats: {
        ...before.stats,
        oceanTotal: 2,
        oceanNames: 1,
        oceanRows: 2,
        oceanSearches: 1,
        oceanNoMatch: 2,
        oceanReserved: 5,
      },
    }),
  );
  const legacy = await report();
  expect(legacy.leadOcean).toMatchObject({ available: true, improvedRetry: true, running: false });
  await expect(run(legacy)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  const retry = (generation: number) =>
    as.mutation(api.freePass.runLeadOcean, {
      ...scope,
      passId: legacy.passId,
      generation,
      improvedRetry: true,
    });
  await retry(legacy.generation);
  await expect(retry(legacy.generation)).rejects.toThrow();
  await finish();
  const after = await report();
  expect(after.leadOcean).toMatchObject({ available: false, improvedRetry: false, running: false });
  expect(after.stats).toMatchObject({
    oceanPriorSearches: 1,
    oceanCounts: 1,
    oceanSearches: 1,
    oceanReserved: 7,
    oceanV2: 1,
    oceanRows: 2,
    oceanReturned: 1,
    oceanConfirmed: 2,
    oceanReasonEmployer: 2,
  });
  expect(after.stats).not.toHaveProperty("oceanNoMatch");
  expect(JSON.stringify(after)).not.toContain("oceanProfile");
  const review = await as.query(api.freePass.fieldReview, { ...scope, contactId: firm });
  expect(review?.stats).toMatchObject({ oceanProfile1_confirmed_employer: 1, oceanConfirmed: 1 });
  expect(JSON.stringify(review)).not.toMatch(/Dana|Reyes|Pine Road|Pine Rd|12000000000000000001/);
  await expect(retry(after.generation)).rejects.toThrow();
  await expect(run(after)).rejects.toThrow();
});

test("a zero-sized lookup leaves no contact, paid work, or reserved records on either investor", async () => {
  const { t, as, scope, run, request, report, finish, firm, respond, read } = await oceanFixture(false);
  request.mockImplementation(async (url, options) =>
    String(url).endsWith("people/search")
      ? Response.json({ data: [], meta: { countOnly: true, total: 0 } })
      : respond(url, options),
  );
  await run();
  await finish();
  const after = await report();
  expect(after.stats).toMatchObject({ oceanCounts: 1, oceanEmpty: 1, oceanReuse: 1, oceanNoMatch: 2, oceanRows: 2 });
  expect(after.stats?.oceanReserved).toBeUndefined();
  expect(after.leadOcean?.available).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  expect((await as.query(api.freePass.fieldReview, { ...scope, contactId: firm }))?.stats.oceanNoMatch).toBe(1);
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  for (const table of ["walletTransactions", "outreachDncBatches", "outreachQueue", "outreachFreeCandidates"] as const)
    expect(await t.run((ctx) => ctx.db.query(table).first())).toBeNull();
});

async function savedOceanFixture(capped = false) {
  const f = await oceanFixture(false);
  const { request, respond, run, finish, report } = f;
  request.mockImplementation(async (url, options) => {
    if (!String(url).endsWith("/people/search")) return respond(url, options);
    vi.setSystemTime(Date.now() + 500);
    if (JSON.parse(String(options?.body)).count) return Response.json({ data: [], meta: { countOnly: true, total: 2 } });
    return Response.json({
      data: [
        { ...oceanPerson, meta: { source_ids: { person_id: "99887766" } }, profile_data: { profile_full_name: "Wrong Name" } },
        {
          ...oceanPerson,
          contact_data: {
            ...oceanPerson.contact_data,
            contact_current_experiences: [{ company_name: "Pecos Supply", job_title: "Owner" }],
            contact_emails: [{ email: namedEmail }],
            contact_phones: [{ phone: office }],
          },
        },
      ],
      meta: capped ? { nextCursor: "do-not-log", depthCapped: true, total: 3 } : { total: 2 },
    });
  });
  await run();
  await finish();
  const result = await report();
  expect(result.stats).toMatchObject({
    oceanSaved: 2, oceanSearches: 1, oceanReuse: 1, oceanExpected: 2, oceanReturned: 2, oceanProbable: 2,
    oceanRejected: 2, oceanReserved: 2,
  });
  expect(result.stats).not.toHaveProperty("oceanEnriched");
  expect(JSON.stringify(result)).not.toMatch(/do-not-log|Pecos Supply|12000000000000000001|oceanProfile/);
  expect(request).toHaveBeenCalledTimes(4);
  request.mockClear();
  return f;
}

test("private investor snapshots re-evaluate new linked evidence locally and preserve history, land queues and wallet", async () => {
  const { as, scope, t, firm, owner, report, read, request, start, status, organizationId } = await savedOceanFixture();
  const { open } = await import("./lib/secretBox");
  const stored = await t.run(ctx => ctx.db.query("outreachOceanEvidence").collect());
  expect(stored).toHaveLength(2);
  expect(stored[0].box).not.toBe(stored[1].box);
  expect(JSON.stringify(stored)).not.toMatch(/Dana|Pecos|14 Pine|12000000000000000001/);
  const plain = await open(stored[0].box);
  expect(plain).toContain("12000000000000000001");
  expect(plain).toContain("Pecos Supply");
  expect(plain).not.toMatch(/99887766|Wrong Name|4325550183|contact_emails|contact_phones|mesaridgeland.com/);
  await start([firm]);
  const land = await status();
  await as.mutation(api.freePass.control, { organizationId, passId: land.passId, generation: land.generation, action: "stop" });
  const paused = await status();
  const before = await report();
  const contact = await read();
  const original = await as.query(api.freePass.fieldReview, { ...scope, contactId: firm });
  expect(original?.stats).toMatchObject({ oceanProfile2_probable_weakAffiliation: 1, oceanProfile2_score: 60 });
  const review = () => as.action(api.skipTrace.reviewSavedOcean, scope);
  const first = await review();
  expect(first.rows).toHaveLength(2);
  expect(first.rows[0].stats).toMatchObject({ oceanCached: 1, oceanProfile2_probable_weakAffiliation: 1 });
  // A newly linked business is additional independent evidence. No change
  // to either target investor, filing or original provider response.
  await t.run(async ctx => {
    const { organizationId, mailing, person, status, createdAt } = (await ctx.db.get(owner))!;
    await ctx.db.insert("outreachContacts", {
      organizationId, mailing, person, status, createdAt, kinds: ["investor"], why: "Affiliated", properties: 5,
      totalValueCents: 0, key: "pecos", company: "Pecos Supply LLC", name: "Pecos Supply LLC", listIds: [],
      home: "14 PINE RD, MIDLAND, TX 79706",
    });
  });
  const second = await review();
  expect(second).toMatchObject({ next: null, unavailable: 0 });
  for (const r of second.rows) {
    expect(r.stats).toMatchObject({ oceanProfile2_confirmed_employer: 1, oceanProfile2_signal_linkedEmployer: 1, oceanCached: 1 });
    expect(r.stats).not.toHaveProperty("oceanProfile1_score");
  }
  expect(JSON.stringify(second)).not.toMatch(/Dana|Pecos|test-key|12000000000000000001|14 Pine|99887766|4325550183/);
  expect(await as.query(api.freePass.fieldReview, { ...scope, contactId: firm })).toEqual(original);
  expect(await report()).toEqual(before);
  expect(await read()).toEqual(contact);
  expect(await status()).toEqual(paused);
  expect(request).not.toHaveBeenCalled();
  for (const table of ["walletTransactions","outreachDncBatches","outreachQueue","outreachFreeCandidates"] as const)
    expect(await t.run(ctx => ctx.db.query(table).first())).toBeNull();
});

test("replay honors pagination holds, list access, current identity, opt-outs, tampering and 14-day expiry", async () => {
  const { t, as, scope, firm, owner, request, read } = await savedOceanFixture(true);
  const { evidenceLifetime } = await import("./lib/oceanEvidence");
  const rows = await t.run(ctx => ctx.db.query("outreachOceanEvidence").collect());
  const review = () => as.action(api.skipTrace.reviewSavedOcean, { ...scope, contactId: firm });
  const saved = await review();
  expect(saved.rows[0].stats).toMatchObject({ oceanCursor: 1, oceanDepth: 1, oceanMoreTotal: 1 });
  expect(JSON.stringify(saved)).not.toContain("do-not-log");
  await expect(t.action(api.skipTrace.reviewSavedOcean, scope)).rejects.toThrow();
  const outsider = await signUp(t, "other@another.example");
  await expect(outsider.as.action(api.skipTrace.reviewSavedOcean, scope)).rejects.toThrow();
  await expect(outsider.as.action(api.skipTrace.reviewSavedOcean, { ...scope, organizationId: outsider.organizationId })).rejects.toThrow();
  const old = await read();
  await t.run(ctx => ctx.db.patch(firm, { person: { name: "Another Officer", source: "roll" } }));
  expect((await review()).rows).toEqual([]);
  await t.run(ctx => ctx.db.patch(firm, { person: old.person, status: "skip" }));
  expect((await review()).rows).toEqual([]);
  await t.run(ctx => ctx.db.patch(firm, { status: old.status, listIds: [] }));
  expect((await review()).rows).toEqual([]);
  await t.run(async ctx => {
    await ctx.db.patch(firm, { listIds: old.listIds });
    await ctx.db.patch(rows.find(r => r.contactId === firm)!._id, { box: rows.find(r => r.contactId === owner)!.box });
  });
  expect((await review()).rows).toEqual([]);
  vi.setSystemTime(Date.now() + evidenceLifetime + 1);
  expect((await as.action(api.skipTrace.reviewSavedOcean, scope)).rows).toEqual([]);
  for (const row of rows) await t.mutation(internal.freePass.expireOceanEvidence, { id: row._id });
  expect(await t.run(ctx => ctx.db.query("outreachOceanEvidence").collect())).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

test("failure to secure private evidence interrupts the free provider before any call or reservation", async () => {
  const { run, finish, request, report } = await oceanFixture(false);
  vi.stubEnv("MAILBOX_KEY", "broken");
  await run();
  await finish();
  expect(request).not.toHaveBeenCalled();
  expect((await report()).leadOcean?.reason).toMatch(/storage/);
  expect((await report()).stats?.oceanReserved).toBeUndefined();
});

test("paged local review includes each eligible investor once and rejects stale worker writes", async () => {
  const { t, as, scope, request, report, firm, organizationId, companyListId } = await savedOceanFixture();
  const { open, seal } = await import("./lib/secretBox");
  const example = await t.run(ctx => ctx.db.query("outreachOceanEvidence")
    .withIndex("by_list_contact", q => q.eq("listId", companyListId).eq("contactId", firm)).unique());
  const saved = JSON.parse(await open(example!.box));
  const pass = await report();
  expect(await t.mutation(internal.freePass.saveOceanEvidence, {
    passId: pass.passId, generation: pass.generation - 1, officer: firm, identity: saved.scope.identity, box: example!.box,
  })).toBe(false);
  const { mailing, person, createdAt } = await t.run(async ctx => (await ctx.db.get(firm))!);
  for (let i = 0; i < 15; i++) {
    const contactId = await t.run(ctx => ctx.db.insert("outreachContacts", {
      organizationId, mailing, person, createdAt, status: "new", kinds: ["investor"], properties: 5, why: "Test",
      totalValueCents: 0, key: "firm", name: company, company, listIds: [companyListId],
    }));
    const box = await seal(JSON.stringify({ ...saved, scope: { ...saved.scope, contactId } }));
    await t.run(ctx => ctx.db.insert("outreachOceanEvidence", { organizationId, contactId, listId: companyListId, box }));
  }
  const first = await as.action(api.skipTrace.reviewSavedOcean, scope);
  const second = await as.action(api.skipTrace.reviewSavedOcean, { ...scope, after: first.next as Id<"outreachContacts"> });
  const third = await as.action(api.skipTrace.reviewSavedOcean, { ...scope, after: second.next as Id<"outreachContacts"> });
  expect([first.rows.length, second.rows.length, third.rows.length]).toEqual([8, 8, 1]);
  expect(new Set([...first.rows,...second.rows,...third.rows].map(r => r.contactId)).size).toBe(17);
  expect(third.next).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
