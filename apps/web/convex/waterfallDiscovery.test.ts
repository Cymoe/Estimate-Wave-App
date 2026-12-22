import { afterEach, expect, test, vi } from "vitest";
import type { ActionCtx } from "./_generated/server";
import type { Check } from "./lib/freeEmail";
import type { Page } from "./lib/investorDiscovery";
import type { TraceInput } from "./lib/skipTrace";
import { freeIdentity } from "./outreach";
import { setup, signUp } from "./test.setup";
import { discoverContacts } from "./waterfallDiscovery";

const at = "2026-05-01T10:00:00.000Z";
const company = "Mesa Ridge LLC";
const person = { name: "Dana Reyes", source: "roll", address: "42 MAIN STREET, MIDLAND, TX 79701" };
const mailing = { address: "42 MAIN STREET", city: "Midland", state: "TX", zip: "79701" };
const phone = "4325550147",
  email = "dreyes@mesaridge.com";
const page = (text: string, url = "https://directory.test/people"): Page => ({ url, title: "Profile", text });
const good = page("Dana Reyes lives at 42 MAIN ST Midland TX 79701. Phone 432 555 0147. Email " + email);
const both = { phone: true, email: true, person: false };
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture(kind: "owner" | "officer" | "company" = "owner") {
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  for (const key of ["TREG_TOKEN", "TREG_TEAM_TOKEN", "TREG_API_KEY"]) vi.stubEnv(key, "");
  const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", send);
  const t = setup();
  const { organizationId, userId } = await signUp(t, "admin@local.example");
  const input: TraceInput =
    kind === "owner"
      ? { name: "REYES DANA", mailing }
      : { company, name: company, mailing, person: kind === "officer" ? person : undefined };
  const job = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId,
      title: "Explicit selection",
      createdBy: userId,
      createdAt: at,
      definition: { who: "investor", county: "Midland" },
      rowCount: 1,
      done: 0,
      truncated: false,
    });
    const running = { at, status: "running" as const, requestedBy: userId };
    const contactId = await ctx.db.insert("outreachContacts", {
      name: input.name,
      mailing,
      company: input.company,
      person: input.person,
      home: input.person?.address,
      key: "target",
      organizationId,
      properties: 5,
      totalValueCents: 0,
      why: "Investor",
      listIds: [listId],
      kinds: ["investor"],
      status: "new",
      createdAt: at,
      enrichment: { phone: running, email: running, person: kind === "company" ? running : { status: "locked" } },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId,
      listId,
      contactId,
      at,
      notBefore: 0,
      state: "active",
      unified: true,
      discovery: true,
      fields: kind === "company" ? ["phone", "email", "person"] : ["phone", "email"],
    });
    return { contactId, queueId, listId };
  });
  const search = vi.fn<(_: string) => Promise<Page[]>>().mockResolvedValue([]);
  const verify = vi.fn<(_: string) => Promise<Check>>().mockResolvedValue({ verdict: "valid" });
  const run = (needs = both) =>
    discoverContacts({ runQuery: t.query.bind(t) } as ActionCtx, job, input, needs, search, verify, send);
  return { t, job, input, run, search, verify, send, organizationId, userId };
}

test("individual lookup uses roll order, keeps address local and returns an unscreened number and only a verified mailbox", async () => {
  const { run, t, search, verify, send, job } = await fixture();
  search.mockResolvedValue([good, page("Dana Reyes, 44 MAIN STREET, Midland TX 79701, 4325550123")]);
  expect(await run()).toEqual({
    phones: [{ number: phone, type: "unknown", line: "personal", source: "exa" }],
    emails: [{ email, source: "exa", verified: true }],
  });
  expect(search.mock.calls).toEqual([['"DANA REYES" "Midland, TX" contact phone email']]);
  expect(verify.mock.calls).toEqual([[email]]);
  expect(send).not.toHaveBeenCalled();
  await t.run(async (ctx) => {
    const target = await ctx.db.get(job.contactId);
    expect(target?.emails).toBeUndefined();
    expect(target?.phones).toBeUndefined();
    expect(await ctx.db.query("outreachFreePasses").first()).toBeNull();
    expect(await ctx.db.query("outreachDncBatches").first()).toBeNull();
    expect(await ctx.db.query("walletTransactions").first()).toBeNull();
  });
});

test("mismatched snippets, untrusted URLs, ambiguous contacts and opt-outs are withheld before verification", async () => {
  const { run, t, search, verify, job, organizationId } = await fixture();
  search.mockResolvedValue([
    page("Dana Reyes, Midland TX ... 42 Main St " + phone + " " + email),
    { ...good, url: "https://fake@directory.test/x" },
    { ...good, url: "http://directory.test/x" },
  ]);
  expect(await run()).toEqual({});
  search.mockResolvedValue([good, page("Dana Reyes 42 Main St Midland TX 4325550166 dreyes@other.test")]);
  expect(await run()).toEqual({});
  await t.run(async (ctx) => {
    await ctx.db.insert("doNotCall", { phone, list: "asked", addedAt: at });
    await ctx.db.insert("emailOptOuts", { organizationId, email, at, how: "reply" });
  });
  search.mockResolvedValue([good]);
  expect(await run()).toEqual({});
  expect(verify).not.toHaveBeenCalled();
  await t.run((ctx) => ctx.db.patch(job.contactId, { status: "skip" }));
  search.mockClear();
  expect(await run()).toEqual({});
  expect(search).not.toHaveBeenCalled();
});

test("return only requested fields and delegate paused mailbox verification to the parent", async () => {
  const { run, search, verify } = await fixture();
  search.mockResolvedValue([good]);
  expect(await run({ ...both, email: false })).toEqual({ phones: [expect.objectContaining({ number: phone })] });
  expect(verify).not.toHaveBeenCalled();
  for (const verdict of ["invalid", "unsure", "pause"] as const) {
    verify.mockResolvedValue({ verdict });
    expect(await run({ ...both, phone: false })).toEqual(
      verdict === "pause" ? { emails: [{ email, source: "exa" }] } : {},
    );
  }
});

test("legacy, free backfills, stale generation, changed list, disabled, canceled and unauthorized jobs never search", async () => {
  const { run, t, job, search, verify, send, userId } = await fixture();
  for (const patch of [
    { unified: undefined },
    { discovery: false },
    { attempt: 1 },
    { free: true },
    { state: "queued" as const },
    { at: "stale" },
    { listId: undefined },
  ]) {
    await t.run((ctx) =>
      ctx.db.patch(job.queueId, {
        unified: true,
        discovery: true,
        attempt: undefined,
        free: undefined,
        state: "active",
        at,
        listId: job.listId,
        ...patch,
      }),
    );
    expect(await run()).toEqual({});
  }
  await t.run((ctx) => ctx.db.patch(job.queueId, { listId: job.listId }));
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
  expect(await run()).toEqual({});
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  await t.run((ctx) => ctx.db.patch(job.listId, { archivedAt: at }));
  expect(await run()).toEqual({});
  await t.run(async (ctx) => {
    await ctx.db.patch(job.listId, { archivedAt: undefined });
    await ctx.db.delete(userId);
  });
  expect(await run()).toEqual({});
  expect(search).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});

test("if the owner changes in flight, suppress the result and do not submit any candidate for verification", async () => {
  const { run, t, job, search, verify } = await fixture();
  search.mockImplementation(async () => {
    await t.run((ctx) => ctx.db.patch(job.contactId, { name: "OTHER OWNER" }));
    return [good];
  });
  expect(await run()).toEqual({});
  expect(verify).not.toHaveBeenCalled();
});

test("linked officer evidence takes precedence without public requests or inherited verification", async () => {
  const { run, t, search, verify, send, organizationId } = await fixture("officer");
  await t.run((ctx) =>
    ctx.db.insert("outreachContacts", {
      name: "Sister LLC",
      company: "Sister LLC",
      key: "sister",
      organizationId,
      person,
      home: person.address,
      mailing,
      properties: 1,
      totalValueCents: 0,
      why: "Investor",
      listIds: [],
      kinds: ["investor"],
      status: "new",
      createdAt: at,
      phones: [{ number: phone, source: "stored", type: "mobile", verified: true, line: "personal" }],
      emails: [{ email, verified: true, source: "stored" }],
    }),
  );
  expect(await run()).toEqual({
    phones: [{ number: phone, type: "mobile", line: "personal", source: "officer-records" }],
    emails: [{ email, source: "officer-records", verified: true }],
  });
  expect(verify.mock.calls).toEqual([[email]]);
  expect(search).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("officer searches precede company fallback and use only name, company and broad geography", async () => {
  const { run, search, verify, send } = await fixture("officer");
  search.mockResolvedValue([page("Dana Reyes, Owner, Mesa Ridge LLC, Midland TX. Phone 432 555 0147, " + email)]);
  expect(await run()).toMatchObject({
    phones: [{ number: phone, source: "officer-affiliation" }],
    emails: [{ email, verified: true }],
  });
  expect(search.mock.calls[0][0]).toContain('"Dana Reyes"');
  expect(JSON.stringify(search.mock.calls)).not.toMatch(/MAIN|79701|official company website|432555|dreyes/);
  expect(verify.mock.calls).toEqual([[email]]);
  expect(send).not.toHaveBeenCalled();
});

test("scan the last active parcel and permit page, excluding stale, contractor and non-owner records", async () => {
  const { run, t, search, verify, send } = await fixture("company");
  await t.run(async (ctx) => {
    for (let i = 0; i < 62; i++) {
      const addressKey = i + 1 + " OAK DR";
      await ctx.db.insert("parcels", {
        county: "Midland",
        cadId: String(i),
        useCode: "C",
        siteAddress: addressKey,
        addressKey,
        owner: company,
        ownerKey: "target",
        mailing,
        ownerOccupied: false,
        companyOwned: true,
        importedAt: at,
        deedDate: "2024-01-01",
        retiredAt: i === 1 ? at : undefined,
      });
      if (i !== 1 && i !== 61) continue;
      for (let j = 0; j < (i === 1 ? 1 : 102); j++) {
        const good = i === 61 && j === 101;
        await ctx.db.insert("permits", {
          source: "city",
          permitNumber: i + "-" + j,
          name: "Permit",
          addressKey,
          county: "Midland",
          city: "Midland",
          appliedAt: i === 61 && j === 0 ? "2022-01-01" : at,
          importedAt: at,
          trades: [],
          status: j === 1 ? "Denied" : undefined,
          contacts: [
            {
              role: !good && j > 2 ? "Contractor" : "Owner",
              company: j === 2 ? "Other LLC" : company,
              email: good ? email : "wrong@mesaridge.com",
              phone: good ? phone : "4325550199",
            },
          ],
        });
      }
    }
  });
  expect(await run()).toMatchObject({
    phones: [{ number: phone, source: "portfolio-permits" }],
    emails: [{ email, verified: true, source: "portfolio-permits" }],
  });
  expect(search).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(verify.mock.calls).toEqual([[email]]);
});

test("person-only company search never verifies, reveals or returns a phone or email", async () => {
  const { run, search, verify, send } = await fixture("company");
  search.mockResolvedValue([
    page("Mesa Ridge LLC, Midland TX\nOwner: Dana Reyes\nOffice: 4325550147\n" + email, "https://mesaridge.com"),
  ]);
  expect(await run({ person: true, email: false, phone: false })).toEqual({
    person: { name: "Dana Reyes", title: "Owner", source: "exa" },
  });
  expect(verify).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("extended Treg fallback accepts only fixed zero-cost routes and only the requested field", async () => {
  const { run, send, verify } = await fixture("company");
  vi.stubEnv("TREG_TOKEN", "fixture");
  send.mockImplementation(async (url) => {
    const route = new URL(String(url)).pathname;
    const data =
      route === "/call/quickenrich.people.search:free"
        ? [
            {
              company_name: company,
              company_url: "mesaridge.com",
              company_phone: phone,
              home_page_email: "office@mesaridge.com",
              country_code: "US",
              region_code: "TX",
              city: "Midland",
            },
          ]
        : [];
    return Response.json({ data }, { headers: { "X-Treg-Cost-Micro": "0" } });
  });
  verify.mockResolvedValue({ verdict: "pause" });
  expect(await run({ ...both, phone: false })).toEqual({
    emails: [{ email: "office@mesaridge.com", source: "quickenrich" }],
  });
  expect(send).toHaveBeenCalled();
  for (const [url, init] of send.mock.calls) {
    expect(String(url)).toMatch(/^https:\/\/treg\.to\/call\/[a-z.-]+:free(?:\?|$)/);
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
    expect(String(url) + String(init?.body)).not.toMatch(/MAIN|79701|hlrlookup|phone\.find|4325550147/);
  }
});

test("conflicting officer matches stay withheld through the company fallback", async () => {
  const { run, search, verify } = await fixture("officer");
  const conflicting = page("Dana Reyes, 42 Main St Midland TX 79701. Phone 432 555 0188. Email dreyes@other.test");
  search.mockResolvedValueOnce([good]).mockResolvedValueOnce([conflicting]).mockResolvedValue([good]);
  expect(await run()).toEqual({});
  expect(verify).not.toHaveBeenCalled();
});

test("a last-minute phone suppression leaves a separately verified email intact", async () => {
  const { run, t, search, verify } = await fixture();
  search.mockResolvedValue([good]);
  verify.mockImplementation(async () => {
    await t.run((ctx) => ctx.db.insert("doNotCall", { phone, list: "asked", addedAt: at }));
    return { verdict: "valid" };
  });
  expect(await run()).toEqual({ emails: [{ email, source: "exa", verified: true }] });
});

test.each(["owner", "officer"] as const)(
  "saved pending %s email is verified before searching, without mutating the private hold",
  async (kind) => {
    const { t, organizationId, run, search, verify, send, job } = await fixture(kind);
    const pending = { email, source: "held-candidate" };
    const id = await t.run(async (ctx) =>
      ctx.db.insert("outreachFreeCandidates", {
        contactId: job.contactId,
        organizationId,
        identity: freeIdentity((await ctx.db.get(job.contactId))!),
        pending,
      }),
    );
    expect(await run({ ...both, phone: false })).toEqual({ emails: [{ ...pending, verified: true }] });
    expect(verify.mock.calls).toEqual([[email]]);
    expect(search).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ pending });
    verify.mockClear();
    await t.run((ctx) => ctx.db.patch(id, { identity: "stale" }));
    expect(await run({ ...both, phone: false })).toEqual({});
    expect(verify).not.toHaveBeenCalled();
  },
);

test("a matching hold does not override opt out or trigger verification for a phone-only request", async () => {
  const { t, organizationId, run, verify, job } = await fixture();
  await t.run(async (ctx) =>
    ctx.db.insert("outreachFreeCandidates", {
      contactId: job.contactId,
      organizationId,
      identity: freeIdentity((await ctx.db.get(job.contactId))!),
      pending: { email, source: "held-candidate" },
    }),
  );
  expect(await run({ ...both, email: false })).toEqual({});
  await t.run((ctx) => ctx.db.insert("emailOptOuts", { organizationId, email, at, how: "reply" }));
  expect(await run({ ...both, phone: false })).toEqual({});
  expect(verify).not.toHaveBeenCalled();
});
