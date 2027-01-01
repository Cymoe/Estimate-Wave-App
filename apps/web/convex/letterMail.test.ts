import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";
import { mailerFor, mailProblem, returnAddress } from "./lib/thanksio";

const AT = "2027-01-04T18:00:00.000Z";
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(AT), toFake: ["Date"] });
  vi.stubEnv("THANKS_IO_API_KEY", "tio-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const letter = {
  house: "Hello {name},\n\nMy name is {me}. I’d like to buy {property} in {city}. Call {phone}.\n\nThank you,",
  land: "Hello {name},\n\nI buy land. Would you sell {property}?",
  small: "I am a private buyer.",
  from: "Jo Webb",
  phone: "432-555-0100",
  back: "Sample Land Co\n1 Main St\nMidland, TX 79701",
};

async function world(role: "staff" | null = "staff") {
  const t = setup();
  const co = await signUp(t, "jo@sample.example", role ? { role } : {});
  await t.run((ctx) => ctx.db.patch(co.organizationId, { toolsUnlockedAt: AT }));
  const list = (title = "Behind on taxes") =>
    t.run((ctx) => ctx.db.insert("outreachLists", { organizationId: co.organizationId, title, definition: { county: "Midland", who: "wholesale", wholesale: "tax" }, rowCount: 0, done: 0, truncated: false, createdBy: co.userId, createdAt: AT } as never));
  const owner = (name: string, listIds: Id<"outreachLists">[], over: Record<string, unknown> = {}, useCode = "A1") =>
    t.run(async (ctx) => {
      const parcelId = await ctx.db.insert("parcels", { county: "Midland", cadId: `R-${name}`, useCode, siteAddress: "100 ELM ST", addressKey: "100 ELM ST", owner: name, mailing: {}, companyOwned: false, ownerOccupied: false, importedAt: AT } as never);
      const property = { parcelId, address: "100 ELM ST", useCode };
      const id = await ctx.db.insert("outreachContacts", {
        organizationId: co.organizationId, key: `k-${name}`, name, mailing: { address: "9 OAK AVE", city: "DALLAS", state: "TX", zip: "75201-1243" }, property,
        properties: 1, totalValueCents: 100, why: "Behind on taxes", kinds: ["wholesale"], listIds, status: "new", createdAt: AT, ...over,
      } as never);
      for (const listId of listIds) await ctx.db.insert("outreachMembers", { organizationId: co.organizationId, listId, contactId: id, snapshot: { property, properties: 1, totalValueCents: 100, why: "Behind on taxes" } } as never);
      return id;
    });
  const ask = (listId: Id<"outreachLists">, contactIds: Id<"outreachContacts">[]) => ({ organizationId: co.organizationId, listId, contactIds, letter, style: 4 });
  const orders = async () => (await co.as.query(api.letterMail.status, { organizationId: co.organizationId })).orders;
  const mails = () => t.run((ctx) => ctx.db.query("letterMails").collect());
  return { t, co, list, owner, ask, orders, mails };
}

type Body = { recipients: Array<Record<string, string>>; preview?: boolean; message: string; metadata?: Record<string, string> } & Record<string, unknown>;
type Opts = { cents?: number; balance?: number; test?: boolean; send?: () => Response; track?: Record<string, unknown>; cancel?: () => Response; list?: () => unknown[] };
/** Thanks.io, answering the calls the app makes. `sent` is what was really ordered. */
function fakeThanks(opts: Opts = {}) {
  const sent: Body[] = [];
  const previews: Body[] = [];
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    expect(init.headers.Authorization).toBe("Bearer tio-key");
    const path = url.replace("https://api.thanks.io/api/v2", "");
    const body = (init.body ? JSON.parse(init.body) : {}) as Body;
    if (path === "/estimate/windowlessletter") {
      const n = body.recipients.length;
      const cents = n * (opts.cents ?? 256);
      const balance = opts.balance ?? 100_000;
      return json({ data: { total_recipients: n, total_cost_in_cents: cents, current_balance_in_cents: balance, covered_by_balance: cents <= balance, test_mode: Boolean(opts.test) } });
    }
    if (path === "/send/windowlessletter" && body.preview === true) {
      previews.push(body);
      return json({ success: true, data: { previews: ["https://img.example/one.png"] } });
    }
    if (path === "/send/windowlessletter") {
      sent.push(body);
      return opts.send?.() ?? json({ id: 700 + sent.length, status: opts.test ? "cancelled" : "reviewing", display_status: opts.test ? "Cancelled" : "Reviewing", authorization_total: body.recipients.length * 256 });
    }
    if (path.startsWith("/orders/list")) return json({ data: opts.list?.() ?? [] });
    if (path.endsWith("/track")) return json({ data: opts.track });
    if (path.endsWith("/cancel")) return opts.cancel?.() ?? json({ order: { status: "cancelled", display_status: "Cancelled" } });
    return json({ data: [{ handwriting_style_id: 4, name: "Foxy Lady", type: "Realistic", sample: "https://img.example/4.png" }, { handwriting_style_id: 13, name: "Arabic", type: "International", sample: "" }] });
  }));
  return { sent, previews, opts };
}

describe("the letter as Thanks.io takes it", () => {
  const to = (name: string) => ({ name, kinds: ["wholesale"], status: "new", why: "", mailing: { address: "9 OAK AVE", city: "DALLAS", state: "TX", zip: "75201" }, property: { address: "100 ELM ST", useCode: "A1" } });

  test("each owner's own words go alongside, and a company gets no stray name", () => {
    const m = mailerFor(letter, "house", [to("SMITH JOHN"), { ...to("OAK LLC"), company: "OAK LLC" }], "Midland", 4);
    expect(m.message).toBe("%CUSTOM1%,\n\nMy name is Jo Webb. I'd like to buy %CUSTOM2% in %CUSTOM3%. Call 432-555-0100.\n\nThank you,\nJo Webb\n432-555-0100\n\nI am a private buyer.");
    expect(m.recipients[0]).toEqual({ name: "Smith John", address: "9 Oak Ave", city: "Dallas", province: "TX", postal_code: "75201", country: "US", custom1: "Hello John", custom2: "your property at 100 Elm St", custom3: "Midland" });
    expect(m.recipients[1].custom1).toBe("Hello");
    expect(m).toMatchObject({ return_name: "Sample Land Co", return_address: "1 Main St", return_city: "Midland", return_state: "TX", return_postal_code: "79701", postage_class: "first_class" });
  });

  test("the return address is read from lines or commas, or asked for again", () => {
    expect(returnAddress("Sample Land Co, PO Box 12, Suite 4, Midland, TX 79701-0012", "Jo")).toEqual({ return_name: "Sample Land Co", return_address: "PO Box 12", return_address2: "Suite 4", return_city: "Midland", return_state: "TX", return_postal_code: "79701-0012" });
    expect(returnAddress("1 Main St\nMidland TX 79701", "Jo")).toMatchObject({ return_name: "Jo", return_address: "1 Main St", return_city: "Midland" });
    expect(returnAddress("Sample Land Co\nMidland, TX", "Jo")).toBeUndefined();
    expect(mailProblem({ ...letter, back: "Midland" }, ["house"])).toContain("return address");
    expect(mailProblem({ ...letter, house: "{name}, hi" }, ["house"])).toContain("just before {name}");
    expect(mailProblem({ ...letter, house: "Hi %EMAIL%" }, ["house"])).toContain("%");
    expect(mailProblem(letter, ["house", "land"])).toBeUndefined();
  });
});

describe("mailing letters", () => {
  test("a quote orders nothing; the order goes to exactly the owners quoted, once, and holds them back everywhere", async () => {
    const w = await world();
    const service = fakeThanks();
    const [a, b] = [await w.list(), await w.list("Another")];
    const ids = [
      await w.owner("SMITH JOHN", [a, b]),
      await w.owner("GREEN SAM EST", [a]),
      await w.owner("JONES ANN", [a], { status: "not_interested" }),
      await w.owner("VANCE ROBERT", [a]),
      await w.owner("LOPEZ MARIA", [a]),
    ];
    const quote = await w.co.as.action(api.letterMail.quote, { ...w.ask(a, ids), limit: 2 });
    expect(quote).toMatchObject({ contactIds: [ids[0], ids[3]], cents: 512, balanceCents: 100_000, covered: true, test: false, previews: ["https://img.example/one.png"] });
    expect(quote.skipped.map((s) => s.name)).toEqual(["GREEN SAM EST", "JONES ANN"]);
    expect(service.sent).toEqual([]);
    expect(service.previews[0].recipients).toHaveLength(1);
    expect(await w.mails()).toEqual([]);

    const ask = { ...w.ask(a, quote.contactIds), cents: 512 };
    // Two taps at once: one order.
    const taps = await Promise.allSettled([w.co.as.action(api.letterMail.order, ask), w.co.as.action(api.letterMail.order, ask)]);
    expect(taps.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(w.co.as.action(api.letterMail.order, ask)).rejects.toThrow("just mailed");
    expect(service.sent).toHaveLength(1);
    expect(service.sent[0].recipients.map((r) => r.name)).toEqual(["Smith John", "Vance Robert"]);
    expect(service.sent[0].preview).toBeUndefined();
    const [order] = await w.orders();
    expect(order).toMatchObject({ count: 2, cents: 512, state: "placed", status: "reviewing", problems: 0 });
    expect(service.sent[0].metadata).toEqual({ letter_order: order.id });

    // The next batch starts after them, and another list won't write to them either.
    expect((await w.co.as.action(api.letterMail.quote, { ...w.ask(a, ids), limit: 2 })).contactIds).toEqual([ids[4]]);
    await expect(w.co.as.action(api.letterMail.quote, { ...w.ask(b, [ids[0]]), limit: 25 })).rejects.toThrow("Nobody here is left");
    expect(await w.co.as.query(api.letterMail.mailed, { organizationId: w.co.organizationId, contactIds: ids })).toEqual([ids[0], ids[3]].map((owner) => ({ owner, why: "already mailed on Jan 4" })));
  });

  test("the same person at the same address gets one letter, even from two records", async () => {
    const w = await world();
    const service = fakeThanks();
    const a = await w.list();
    const ids = [await w.owner("SMITH JOHN", [a], { key: "one" }), await w.owner("SMITH JOHN", [a], { key: "two" })];
    const quote = await w.co.as.action(api.letterMail.quote, { ...w.ask(a, ids), limit: 25 });
    expect(quote.contactIds).toEqual([ids[0]]);
    await w.co.as.action(api.letterMail.order, { ...w.ask(a, quote.contactIds), cents: quote.cents });
    await expect(w.co.as.action(api.letterMail.quote, { ...w.ask(a, [ids[1]]), limit: 25 })).rejects.toThrow("Nobody here is left");
    expect(service.sent).toHaveLength(1);
  });

  test("house and land owners on one list each get their own letter, as two orders", async () => {
    const w = await world();
    const service = fakeThanks();
    const a = await w.list();
    const ids = [await w.owner("SMITH JOHN", [a]), await w.owner("LOPEZ MARIA", [a], {}, "C1")];
    const quote = await w.co.as.action(api.letterMail.quote, { ...w.ask(a, ids), limit: 25 });
    expect(quote.cents).toBe(512);
    expect(await w.co.as.action(api.letterMail.order, { ...w.ask(a, quote.contactIds), cents: 512 })).toEqual({ mailed: 2, test: false });
    expect(service.sent.map((s) => [s.recipients[0].name, s.message.includes("I buy land")])).toEqual([["Smith John", false], ["Lopez Maria", true]]);
  });

  test("a new price, a short balance or a changed mind orders nothing", async () => {
    const w = await world();
    const service = fakeThanks();
    const a = await w.list();
    const id = await w.owner("SMITH JOHN", [a]);
    const ask = w.ask(a, [id]);
    service.opts.cents = 300;
    await expect(w.co.as.action(api.letterMail.order, { ...ask, cents: 256 })).rejects.toThrow("price changed");
    service.opts.balance = 100;
    expect((await w.co.as.action(api.letterMail.quote, { ...ask, limit: 25 })).covered).toBe(false);
    await expect(w.co.as.action(api.letterMail.order, { ...ask, cents: 300 })).rejects.toThrow("enough money");
    service.opts.balance = undefined;
    await w.t.run((ctx) => ctx.db.patch(id, { email: { state: "opted_out", at: AT } }));
    await expect(w.co.as.action(api.letterMail.order, { ...ask, cents: 300 })).rejects.toThrow();
    expect(service.sent).toEqual([]);
    expect(await w.mails()).toEqual([]);
  });

  test("a refused order frees its owners; one whose answer was lost never goes again, and can be found later", async () => {
    const w = await world();
    const service = fakeThanks({ send: () => new Response(JSON.stringify({ message: "Bad style for tio-key" }), { status: 422 }) });
    const a = await w.list();
    const ask = { ...w.ask(a, [await w.owner("SMITH JOHN", [a])]), cents: 256 };
    const refused = await w.co.as.action(api.letterMail.order, ask);
    expect(refused.mailed).toBe(0);
    expect(refused.problem).toContain("Bad style");
    expect(refused.problem).not.toContain("tio-key");
    expect(await w.mails()).toEqual([]);

    service.opts.send = () => { throw new TypeError("network"); };
    expect((await w.co.as.action(api.letterMail.order, ask)).problem).toContain("may have gone");
    const [order] = await w.orders();
    expect(order.state).toBe("unsure");
    await expect(w.co.as.action(api.letterMail.order, ask)).rejects.toThrow("just mailed");
    expect(service.sent).toHaveLength(2);

    const check = { organizationId: w.co.organizationId, orderId: order.id };
    expect((await w.co.as.action(api.letterMail.refresh, check)).problem).toContain("doesn't show this order");
    expect(await w.mails()).toHaveLength(1);
    service.opts.list = () => [{ id: 9, metadata: { letter_order: order.id }, status: "Printing" }];
    service.opts.track = {
      order: { status: "Fulfilled", grand_total: 250 }, returned: [],
      errors: [{ name: "Smith John", address: "9 Oak Ave", postal_code: "75201-1243", failure: "No mail here" }],
    };
    expect(await w.co.as.action(api.letterMail.refresh, check)).toEqual({});
    expect((await w.orders())[0]).toMatchObject({ state: "placed", status: "fulfilled", cents: 250, problems: 1 });
    expect((await w.mails())[0].problem).toBe("No mail here");
  });

  test("cancelling frees the owners, unless it's already printing; test mode mails nobody", async () => {
    const w = await world();
    const service = fakeThanks({ cancel: () => new Response(JSON.stringify({ status: "failed" }), { status: 409 }) });
    const a = await w.list();
    const ask = { ...w.ask(a, [await w.owner("SMITH JOHN", [a])]), cents: 256 };
    await w.co.as.action(api.letterMail.order, ask);
    const one = { organizationId: w.co.organizationId, orderId: (await w.orders())[0].id };
    expect((await w.co.as.action(api.letterMail.cancel, one)).problem).toContain("too late");
    expect(await w.mails()).toHaveLength(1);
    service.opts.cancel = undefined;
    expect(await w.co.as.action(api.letterMail.cancel, one)).toEqual({ cancelled: true });
    expect(await w.mails()).toEqual([]);
    expect((await w.orders())[0].state).toBe("cancelled");

    service.opts.test = true;
    expect(await w.co.as.action(api.letterMail.order, ask)).toEqual({ mailed: 1, test: true });
    expect(await w.mails()).toEqual([]);
  });

  test("only Webb Leads staff, and only once the key is set", async () => {
    const outsider = await world(null);
    const service = fakeThanks();
    const a = await outsider.list();
    const ids = [await outsider.owner("SMITH JOHN", [a])];
    await expect(outsider.co.as.action(api.letterMail.quote, { ...outsider.ask(a, ids), limit: 25 })).rejects.toThrow("staff");
    await expect(outsider.co.as.action(api.letterMail.order, { ...outsider.ask(a, ids), cents: 256 })).rejects.toThrow("staff");
    expect(await outsider.co.as.query(api.letterMail.status, { organizationId: outsider.co.organizationId })).toEqual({ allowed: false, connected: false, orders: [] });

    const w = await world();
    expect(await w.co.as.action(api.letterMail.styles, { organizationId: w.co.organizationId })).toEqual([{ id: 4, name: "Foxy Lady", sample: "https://img.example/4.png" }]);
    vi.stubEnv("THANKS_IO_API_KEY", "");
    expect(await w.co.as.query(api.letterMail.status, { organizationId: w.co.organizationId })).toMatchObject({ allowed: true, connected: false });
    await expect(w.co.as.action(api.letterMail.styles, { organizationId: w.co.organizationId })).rejects.toThrow("isn't connected");
    expect(service.sent).toEqual([]);
  });
});
