import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { personAttemptKey } from "./lib/personAlternatives";
import { seal } from "./lib/secretBox";
import { ReceiptUnavailable, type Field, type TraceInput } from "./lib/skipTrace";
import { openBudget } from "./outreachCosts";
import { lifetime, receiptFetch, receiptFor, markReceiptSaved } from "./outreachReceipts";
import { savedContactEvidence } from "./savedContactEvidence";
import { setup, signUp } from "./test.setup";

const at = "2026-05-01T10:00:00.000Z";
const company = "Mesa Ridge LLC";
const person = { name: "Dana Reyes", source: "tx-comptroller", address: "42 MAIN STREET, MIDLAND, TX 79701" };
const input: TraceInput = { name: company, company, person, mailing: { address: "42 Main St", city: "Midland", state: "TX" } };
const phone = "4325550147", email = "dreyes@mesaridge.test";
const named = { first_name: "Dana", last_name: "Reyes" };
const found = { ...named, phones: [{ number: phone, isConnected: true, dnc: false }], emails: [{ email, verified: true }] };
const hit = { persons: [found], hit: true, credits_deducted: 5 };
const alternative = { ...input, person: { ...person, address: "321 ELM STREET, MIDLAND, TX 79701" } };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  vi.useFakeTimers({ now: Date.parse(at), toFake: ["Date"] });
  vi.stubEnv("MAILBOX_KEY", btoa("s".repeat(32)));
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  const network = vi.fn(async (): Promise<Response> => { throw new Error("Unexpected network"); });
  vi.stubGlobal("fetch", network);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "admin@local.example");
  const job = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, title: "Synthetic investor", definition: { who: "investor", county: "Midland" },
      createdAt: at, createdBy: userId, rowCount: 1, done: 0, truncated: false,
    });
    const budgetId = await openBudget(ctx, organizationId, userId, listId);
    const running = { status: "running" as const, requestedBy: userId, at, budgetId };
    const contactId = await ctx.db.insert("outreachContacts", {
      name: company, company, person, mailing: input.mailing, properties: 5, totalValueCents: 0, organizationId,
      key: "owner", why: "Investor", listIds: [listId], kinds: ["investor"], status: "new", createdAt: at,
      enrichment: { phone: running, email: running, person: { status: "locked" } },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId, listId, contactId, at, budgetId, notBefore: 0, state: "active", unified: true, discovery: true,
      fields: ["email", "phone"],
    });
    return { queueId, contactId, listId };
  });
  const ctx = {
    runQuery: t.query.bind(t), runMutation: t.mutation.bind(t),
    storage: {
      get: async (file: Id<"_storage">) => new Blob([await t.run(async ctx => (await ctx.storage.get(file))!.text())]),
      store: (blob: Blob) => t.run(ctx => ctx.storage.store(blob)),
    },
  } as unknown as ActionCtx;
  const run = (fields: Field[] = ["email", "phone"], who = input) => savedContactEvidence(ctx, job, who, fields);
  async function save(source = "tracerfy", data: unknown = hit, who = input) {
    return t.run(async ctx => {
      const budgetId = await openBudget(ctx, organizationId, userId, job.listId);
      const { listId, contactId } = job;
      const queueId = await ctx.db.insert("outreachQueue", {
        organizationId, listId, contactId, at, budgetId, notBefore: 0, state: "active", fields: ["email"],
      });
      await ctx.db.delete(queueId);
      const payload = { queueId, contactId, source, status: 200, input: who, body: JSON.stringify(data) };
      const file = await ctx.storage.store(new Blob([await seal(JSON.stringify(payload))]));
      return ctx.db.insert("outreachReceipts", {
        organizationId, listId, contactId, queueId, source, status: 200, budgetId, file,
        ...(source === "tracerfy" ? (data as typeof hit).hit ? { billed: "hit" as const, credits: 5 }
          : { billed: "miss" as const, credits: 0 } : { billed: "unknown" as const }),
        saved: false, review: true, candidatePhones: 1, candidateEmails: 1,
      });
    });
  }
  const recheck = (id: Id<"outreachReceipts">) =>
    as.action(api.outreachReceipts.reprocess, { organizationId, listId: job.listId, id });
  return { t, ctx, run, save, job, network, recheck };
}

test("both archives reuse only requested candidates, never an old clearance, without contacting a provider or writing", async () => {
  const { t, run, save, network } = await fixture();
  await save();
  await save("enformion", { person: { name: { firstName: "Dana", lastName: "Reyes" }, phones: found.phones, emails: found.emails } });
  const before = await t.run(ctx => ctx.db.query("outreachBudgets").collect());
  const result = await run();
  expect(result.covered).toEqual(["tracerfy", "enformion"]);
  expect(result.review).toEqual([]);
  expect(result.coveredKeys).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain(email);
  expect(JSON.stringify(result)).not.toContain(phone);
  expect(await result.vendor?.trace(input)).toEqual({
    phones: [{ number: phone, type: "unknown", line: "personal", source: "tracerfy", receiptId: expect.any(String), matchedOfficer: person.name }],
    emails: [{ email, source: "tracerfy", receiptId: expect.any(String), matchedOfficer: person.name }],
  });
  const emailOnly = await run(["email"]);
  expect(await emailOnly.vendor?.trace(input)).toEqual({ emails: [{ email, source: "tracerfy", receiptId: expect.any(String), matchedOfficer: person.name }] });
  expect(await emailOnly.vendor?.trace(input, "phone")).toEqual({});
  expect(await t.run(ctx => ctx.db.query("outreachBudgets").collect())).toEqual(before);
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
  expect(network).not.toHaveBeenCalled();
});

test("a covered miss, a different historical address, and a wrong identity never leak a candidate", async () => {
  const { run, save } = await fixture();
  await save("tracerfy", { hit: false, persons: [], credits_deducted: 0 });
  await save("enformion", { person: found }, alternative);
  const old = await run();
  expect(old.covered).toEqual(["tracerfy"]);
  expect(old.review).toEqual([]);
  expect(old.vendor).toBeUndefined();
  expect(old.coveredKeys).toContain(await personAttemptKey("enformion", alternative));
  const exact = await run(["email"], alternative);
  expect((await exact.vendor?.trace(alternative))?.emails?.[0].email).toBe(email);
  expect(await exact.vendor?.trace(input)).toEqual({});
  expect(await exact.vendor?.trace({ ...alternative, person: { ...alternative.person, name: "Dana M Reyes" } })).toEqual({});
  await save("enformion", { person: { ...found, first_name: "Pat" } });
  const held = await run();
  expect(held.vendor).toBeUndefined();
  expect(held.review).toEqual(["enformion"]);
  expect(held.reviewKeys).toEqual([await personAttemptKey("enformion", input)]);
});

test("only rechecked rejections can allow an independent lookup, without reusing or clearing the old replies", async () => {
  const { t, run, save, recheck, network } = await fixture();
  const rejected = await save("enformion", { person: { ...found, first_name: "Pat" } });
  const missing = await save("tracerfy", { ...hit, persons: [{ ...named, phones: [], emails: [] }] });
  expect((await run()).independentRetry).toBeFalsy();
  await recheck(rejected);
  expect((await run()).independentRetry).toBeFalsy();
  await recheck(missing);
  const result = await run();
  expect(result).toMatchObject({ independentRetry: true, covered: ["tracerfy", "enformion"],
    review: ["tracerfy", "enformion"], vendor: undefined });
  expect(result.reviewKeys).toEqual(result.coveredKeys);
  expect(JSON.stringify(result)).not.toContain(phone);
  expect(JSON.stringify(result)).not.toContain(email);
  expect(network).not.toHaveBeenCalled();
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
  for (const change of [
    { name: "Dana M Reyes" }, { address: "42 MAIN STREET, MIDLAND, TX 79702" }, { source: "unverified" },
  ]) expect((await run(["phone"], { ...input, person: { ...person, ...change } })).independentRetry).toBeFalsy();
  await t.run(ctx => ctx.db.patch(missing, { credits: 4 }));
  expect((await run()).independentRetry).toBeFalsy();
});

test("an available candidate on another receipt keeps the hold in place", async () => {
  const { run, save, recheck } = await fixture();
  await recheck(await save("enformion", { isError: false }));
  expect((await run()).independentRetry).toBe(true);
  await save();
  const current = await run();
  expect(current.independentRetry).toBeFalsy();
  expect(current.review).toEqual(["enformion"]);
  expect(current.vendor).toBeDefined();
});

test("an empty recheck cannot override a recovered candidate, changed reason, stale timestamp or open job", async () => {
  const { t, run, save, job, recheck } = await fixture();
  const id = await save("enformion", { isError: false, person: { emails: [{ email }], phones: [] } });
  await recheck(id);
  expect((await run()).independentRetry).toBe(true);
  const original = (await t.run(ctx => ctx.db.get(id)))!;
  for (const change of [
    { recoveredBox: "private" }, { candidatePhones: 1 }, { candidateEmails: 1 }, { saved: true },
    { reason: "Review" }, { reviewedAt: Date.now() - 10 }, { reviewedAt: Date.now() + 10 },
    { queueId: job.queueId }, { file: undefined },
  ]) {
    await t.run(ctx => ctx.db.patch(id, change));
    expect((await run()).independentRetry).toBeFalsy();
    await t.run(ctx => ctx.db.replace(id, original));
  }
});

test.each([
  { person: { ...found, isDeceased: true } }, { opted_out: true, person: {} },
  { person: { phones: [{ number: phone, isDNC: true }] } },
  { person: { emails: [{ email, suppressed: true }] } },
  { isError: true, person: {} }, { isError: false, results: [found] },
  { person: { ...named, name: { firstName: "Pat" } } },
  { person: { ...named, suffix: "Jr" } }, { persons: [found, found] }, {}, { person: [] },
])("provider errors, restrictions or unresolved conflicts still block after review (%#)", async data => {
  const { run, save, recheck } = await fixture();
  await recheck(await save("enformion", data));
  const result = await run();
  expect(result.review).toEqual(["enformion"]);
  expect(result.independentRetry).toBeFalsy();
  expect(result.vendor).toBeUndefined();
});

test("one job reads each archive once, while officer identity and expiry are evaluated per attempt", async () => {
  const { ctx, job, save } = await fixture();
  const cache = new Map();
  const other = { ...input, person: { ...person, name: "Pat Reyes" } };
  await save();
  await save("enformion", { person: { ...found, first_name: "Pat", emails: [{ email: "pat@mesaridge.test" }] } }, other);
  const reads = vi.spyOn(ctx.storage, "get");
  const first = await savedContactEvidence(ctx, job, input, ["email"], cache);
  const second = await savedContactEvidence(ctx, job, other, ["email"], cache);
  expect((await first.vendor?.trace(input))?.emails).toEqual([{ email, source: "tracerfy", receiptId: expect.any(String), matchedOfficer: person.name }]);
  expect((await second.vendor?.trace(other))?.emails).toEqual([
    { email: "pat@mesaridge.test", source: "enformion", receiptId: expect.any(String), matchedOfficer: "Pat Reyes" },
  ]);
  expect(await first.vendor?.trace(other)).toEqual({});
  expect(reads).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(lifetime + 10);
  expect(await first.vendor?.trace(input)).toEqual({});
});

test("a corrupt envelope, original review hold, expired payload and different list all fail closed", async () => {
  const { run, t, save } = await fixture();
  const id = await save();
  const other = await save("enformion", { person: found });
  await t.run(async ctx => {
    await ctx.db.patch(id, { reason: "Review" });
    await ctx.db.patch(other, { file: (await ctx.db.get(id))!.file });
  });
  expect(await run()).toMatchObject({ review: ["tracerfy", "enformion"], vendor: undefined });
  await t.run(ctx => ctx.db.patch(id, { listId: undefined }));
  expect((await run()).covered).toEqual(["enformion"]);
  vi.advanceTimersByTime(lifetime + 100);
  expect(await run()).toMatchObject({ covered: [], vendor: undefined });
});

test("DNC, current suppressions and changes to the active officer are checked again at consumption", async () => {
  const { save, t, run, job } = await fixture();
  await save();
  const old = await run();
  await t.run(ctx => ctx.db.insert("doNotCall", { phone, list: "asked", addedAt: at }));
  expect(await old.vendor?.trace(input)).toMatchObject({ phones: [], emails: [{ email }] });
  await t.run(ctx => ctx.db.patch(job.contactId, { person: { ...person, name: "Pat Reyes" } }));
  const stale = await old.vendor?.trace(input);
  expect(stale?.phones).toEqual([]);
  expect(stale?.emails).toEqual([]);
});

test("cross-source duplicates preserve explicit blocks while keeping the other channel available", async () => {
  const { save, run } = await fixture();
  await save();
  await save("enformion", { person: { ...found, phones: [{ number: phone, doNotCall: true }] } });
  const result = await run();
  const candidates = await result.vendor?.trace(input);
  expect(candidates?.phones?.length ?? 0).toBe(0);
  expect(candidates?.emails).toHaveLength(1);
});

test("live receipt transport holds an unrelated Enformion match without exposing the suggestion", async () => {
  const { ctx, t, job } = await fixture();
  const state = { review: false };
  const reply = vi.fn(async () => Response.json({ person: { ...found, first_name: "Pat" } }));
  const read = receiptFetch(ctx, job.queueId, job.contactId, "enformion", input, reply, state);
  await expect(read("https://fixture.test")).rejects.toThrow(ReceiptUnavailable);
  expect(state.review).toBe(true);
  expect(reply).toHaveBeenCalledTimes(1);
  const receipt = await t.run(ctx => ctx.db.query("outreachReceipts").unique());
  expect(receipt).toMatchObject({ review: true, candidateEmails: 0, candidatePhones: 0 });
  expect(JSON.stringify(receipt)).not.toContain(email);
});

test("a 2xx receipt with no attributable officer cannot reach the live Tracerfy importer", async () => {
  const { ctx, job } = await fixture();
  const state = { review: false };
  const reply = async () => Response.json({ ...hit, persons: [{ emails: [email] }] });
  const read = receiptFetch(ctx, job.queueId, job.contactId, "tracerfy", input, reply, state);
  await expect(read("https://fixture.test")).rejects.toThrow(ReceiptUnavailable);
  expect(state.review).toBe(true);
});

test("an attributed Enformion reply cannot bypass screening or import a blocked line", async () => {
  const { ctx, job } = await fixture();
  const reply = async () => Response.json({ person: {
    ...found, phones: [...found.phones, { number: "4325550110", isDNC: true }],
  } });
  const read = receiptFetch(ctx, job.queueId, job.contactId, "enformion", input, reply);
  const result = await (await read("https://fixture.test")).json();
  expect(result.person.phones).toEqual([{ number: phone, line: "personal", source: "enformion", type: "unknown" }]);
  expect(result.person.emails).toEqual([{ email, source: "enformion" }]);
});

test("nameless Tracerfy responses cannot reach an individual field plan", async () => {
  const { ctx, job } = await fixture();
  const target: TraceInput = { name: "Dana Reyes", mailing: input.mailing, requestedFields: ["email"] };
  const state = { review: false };
  const reply = async () => Response.json({ ...hit, persons: [{ emails: [email] }] });
  const read = receiptFetch(ctx, job.queueId, job.contactId, "tracerfy", target, reply, state);
  await expect(read("https://fixture.test")).rejects.toThrow(ReceiptUnavailable);
  expect(state.review).toBe(true);
});

test("same-source alternate replies count only the exact accepted receipt and expose no receipt on the contact", async () => {
  const { ctx, job, t } = await fixture();
  const first = { ...input };
  const second = { ...alternative };
  for (const target of [first, second]) {
    const read = receiptFetch(ctx, job.queueId, job.contactId, "tracerfy", target, async () => Response.json(hit));
    await read("https://fixture.test");
  }
  const matched = receiptFor(first, "tracerfy").receiptId!;
  const other = receiptFor(second, "tracerfy").receiptId!;
  expect(matched).toBeTruthy();
  expect(other).not.toBe(matched);
  expect(receiptFor({ ...first }, "tracerfy")).toEqual({});
  const { writeEnrichment } = await import("./outreach");
  await t.run(ctx => writeEnrichment(ctx, { contactId: job.contactId, queueId: job.queueId, field: "email",
    source: "tracerfy", emails: [{ email, source: "tracerfy", receiptId: matched, verified: true }] }));
  expect(await t.run(ctx => ctx.db.get(matched))).toMatchObject({ saved: true, review: false });
  expect(await t.run(ctx => ctx.db.get(other))).toMatchObject({ saved: false, review: true });
  expect((await t.run(ctx => ctx.db.get(job.contactId)))?.emails).toEqual([{ email, source: "tracerfy", verified: true }]);
});

test("replay updates the original provider budget once, never the newer same-source response", async () => {
  const { t, job, save } = await fixture();
  const original = await save();
  const other = await save("tracerfy", hit, alternative);
  await t.run(async ctx => {
    const originalBudget = (await ctx.db.get(original))!.budgetId;
    await ctx.db.patch(originalBudget, { receipts: { billedHits: 1, saved: 0, responses: 1, review: 1, credits: 5 } });
    const current = (await ctx.db.get(job.queueId))!.budgetId!;
    for (let i = 0; i < 2; i++)
      await markReceiptSaved(ctx, current, job.contactId, "saved-contact", job.queueId, [{ receiptId: original, source: "tracerfy" }]);
    expect((await ctx.db.get(originalBudget))?.receipts).toMatchObject({ saved: 1, review: 0 });
    expect((await ctx.db.get(current))?.receipts?.saved ?? 0).toBe(0);
    expect((await ctx.db.get(other))?.saved).toBe(false);
  });
});

test("pending polls and missing-street candidates stay visible in costs without leaking names or contact details", async () => {
  const { ctx, job, t } = await fixture();
  const answers = [{ job_id: "private", credits_held: 1 }, { status: "pending" }, { status: "processing" }];
  const read = receiptFetch(ctx, job.queueId, job.contactId, "usaskips", { ...input }, async () => Response.json(answers.shift()));
  for (let i = 0; i < 3; i++) await read("https://fixture.test");
  for (const source of ["usaskips-search", "millionphones", "fastappend", "skipreach"]) {
    const reply = source === "usaskips-search" ? { results: [found], total: 1 } : { surprise: email };
    await receiptFetch(ctx, job.queueId, job.contactId, source, { ...input }, async () => Response.json(reply))("https://fixture.test");
  }
  const review = (await t.run(ctx => ctx.db.query("outreachReceipts").collect())).filter(row => row.review);
  expect(review).toHaveLength(5);
  expect(review.find(row => row.source === "usaskips")?.reason).toMatch(/job status/);
  expect(review.find(row => row.source === "usaskips-search")?.reason).toMatch(/street/);
  expect(review.every(r => !!r.reason)).toBe(true);
  expect(JSON.stringify(review)).not.toContain(email);
  expect(JSON.stringify(review)).not.toContain(phone);
  expect(JSON.stringify(review)).not.toContain("Dana");
});

test("USASkips submission, status and final array only credit the accepted receipt", async () => {
  const { ctx, job, t } = await fixture();
  const target = { ...input };
  const answers = [{ job_id: "private", credits_held: 1 }, { status: "completed" }, [{ id: "ref", result: found }]];
  const read = receiptFetch(ctx, job.queueId, job.contactId, "usaskips", target, async () => Response.json(answers.shift()));
  for (let i = 0; i < 3; i++) await read("https://fixture.test");
  const receipt = receiptFor(target, "usaskips").receiptId;
  await t.run(async ctx => {
    const budgetId = (await ctx.db.get(job.queueId))!.budgetId!;
    await markReceiptSaved(ctx, budgetId, job.contactId, "usaskips", job.queueId, [{ source: "usaskips", receiptId: receipt }]);
    expect((await ctx.db.get(budgetId))?.receipts).toMatchObject({ saved: 1, review: 0, responses: 3 });
    const all = await ctx.db.query("outreachReceipts").collect();
    expect(all.filter(row => row.saved).map(r => r._id)).toEqual([receipt]);
  });
});

test.each(["usaskips", "skipreach", "fastappend"])(
  "%s keeps both fields privately and can supply the other one only under a later approval", async source => {
    const { ctx, job, run, t, network } = await fixture();
    const earlier = await t.run(async ctx => {
      const live = (await ctx.db.get(job.queueId))!;
      const { contactId, listId, organizationId } = live;
      const userId = (await ctx.db.get(live.budgetId!))!.requestedBy;
      const budgetId = await openBudget(ctx, organizationId, userId, listId);
      return ctx.db.insert("outreachQueue", { organizationId, listId, contactId, at, budgetId,
        notBefore: 0, state: "active", fields: ["email"] });
    });
    const trace: TraceInput = { ...input, requestedFields: ["email"] };
    const send = vi.fn(async () => Response.json({
      found: true, name: person.name, current_address: person.address, credits_charged: 1,
      phones: [{ number: phone, line_type: "Mobile" }], emails: [email],
    }));
    await receiptFetch(ctx, earlier, job.contactId, source, trace, send)("https://fixture.invalid");
    const id = receiptFor(trace, source).receiptId!;
    expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ candidateEmails: 1, candidatePhones: 1, review: true });
    expect((await run()).vendor).toBeUndefined(); // earlier job is still open
    await t.run(async ctx => {
      const original = (await ctx.db.get(earlier))!;
      await markReceiptSaved(ctx, original.budgetId!, job.contactId, source, earlier, [{ source, receiptId: id }]);
      await ctx.db.delete(earlier);
    });
    const before = await t.run(ctx => ctx.db.query("outreachBudgets").collect());
    const result = await run(["phone"]);
    expect(result.covered).toEqual([source]);
    expect(result.review).toEqual([]);
    const candidate = await result.vendor?.trace(input);
    expect(candidate).toEqual({ phones: [{ number: phone, line: "personal", type: "mobile", source,
      matchedOfficer: person.name, receiptId: id }] });
    expect(await result.vendor?.trace(input, "email")).toEqual({});
    expect(await result.vendor?.trace(alternative)).toEqual({});
    const wrongZip = { ...input, person: { ...person, address: person.address.replace("79701", "79702") } };
    expect(await result.vendor?.trace(wrongZip)).toEqual({});
    expect(await run(["phone"], wrongZip)).toMatchObject({ review: [source], vendor: undefined });
    const recovered = await (await run(["email"])).vendor?.trace(input);
    expect(recovered).toEqual({ emails: [{ email, source, matchedOfficer: person.name, receiptId: id }] });
    expect((await t.run(ctx => ctx.db.get(job.contactId)))?.phones).toBeUndefined();
    expect(await t.run(ctx => ctx.db.query("outreachBudgets").collect())).toEqual(before);
    expect(send).toHaveBeenCalledTimes(1);
    expect(network).not.toHaveBeenCalled();
    vi.advanceTimersByTime(lifetime + 1);
    expect(await result.vendor?.trace(input)).toEqual({});
  },
);
