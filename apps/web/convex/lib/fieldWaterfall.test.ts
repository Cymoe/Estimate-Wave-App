// Synthetic vendors only. Exercise the same field coordinator used by an
// approved Outreach job, including its real ordering and response cache.
import { expect, test, vi } from "vitest";
import { contactWaterfall, scopeRetryVendors } from "./contactWaterfall";
import type { ContactPlan } from "./personPlan";
import { TURN_MISSED } from "./personalSources";
import { CREDIT_WAIT, ReceiptUnavailable, type Field, type Found, type TraceInput, type Vendor } from "./skipTrace";

type Options = Parameters<typeof contactWaterfall>[0];
const input: TraceInput = {
  company: "Example LLC",
  name: "Example LLC",
  mailing: {},
  person: { name: "Dana Reyes", source: "tx-comptroller", title: "Managing member" },
};
const alternate: TraceInput = { ...input, person: { name: "Jordan Parks", source: "tx-comptroller" } };
const phone = { number: "4325550100", type: "mobile" as const, source: "fixture" };
const email = { email: "dana@example.com", source: "fixture" };
const both: Found = { phones: [phone], emails: [email] };

function vendor(name: string, reply: Found = {}, fields: Field[] = ["email", "phone"]) {
  return { name, connected: true, fields, trace: vi.fn<Vendor["trace"]>(async () => reply) };
}
function setup(vendors: Vendor[], overrides: Partial<ContactPlan> = {}) {
  const plan: ContactPlan = {
    reuse: [],
    targets: () => [{ input }],
    accept: async (_, found, open) => ({
      ...(open.includes("email") && found.emails && { emails: found.emails }),
      ...(open.includes("phone") && found.phones && { phones: found.phones }),
    }),
    ...overrides,
  };
  const options: Options = {
    fields: ["phone", "email"],
    vendors,
    input,
    bulkDnc: true,
    prepare: async () => plan,
    current: async () => true,
    linked: async () => ({}),
    freeCheck: async () => ({ verdict: "valid" }),
    verifier: { name: "zerobounce", connected: true, verify: vi.fn(async () => "valid" as const) },
  };
  return options;
}

test("a shuffled stack follows approved order, never calling an unlisted source", async () => {
  const calls: string[] = [];
  const stack = [
    "enformion",
    "other",
    "millionphones",
    "leadmagic",
    "fastappend",
    "tracerfy",
    "usaskips-search",
    "skipreach",
    "usaskips",
  ].map((name) => ({
    ...vendor(name, {}, name === "leadmagic" ? ["email"] : ["phone", "email"]),
    trace: async () => {
      calls.push(name);
      return {};
    },
  }));
  await contactWaterfall(setup(stack));
  expect(calls).toEqual([
    "leadmagic",
    "usaskips",
    "usaskips-search",
    "skipreach",
    "millionphones",
    "tracerfy",
    "fastappend",
    "enformion",
  ]);
});

test("a single bundled answer closes both fields before another officer or provider can be billed", async () => {
  const first = vendor("usaskips", both),
    last = vendor("tracerfy", both);
  const options = setup([last, first], { targets: () => [{ input }, { input: alternate }] });
  const result = await contactWaterfall(options);
  expect(first.trace).toHaveBeenCalledTimes(1);
  expect(first.trace.mock.calls[0][0].requestedFields?.slice().sort()).toEqual(["email", "phone"]);
  expect(last.trace).not.toHaveBeenCalled();
  expect(options.verifier.verify).not.toHaveBeenCalled();
  expect(result.find((r) => r.field === "phone")).toMatchObject({ source: "usaskips", found: { phones: [phone] } });
  expect(result.find((r) => r.field === "email")).toMatchObject({
    source: "usaskips",
    found: { emails: [{ ...email, verified: true }] },
  });
});

test("new-source retries scope work and personal lookups before choosing an officer or sharing a reply", async () => {
  const oldFinder = vendor("leadmagic", both, ["email"]);
  const oldTrace = vendor("tracerfy", both);
  const phoneOnly = vendor("usaskips", both);
  const emailOnly = vendor("enformion", both);
  const targets = vi.fn(() => [{ input }]);
  const scoped = scopeRetryVendors([oldFinder, phoneOnly, oldTrace, emailOnly], {
    phone: ["usaskips"], email: ["enformion"],
  });
  const result = await contactWaterfall(setup(scoped, { targets }));
  expect(targets).toHaveBeenCalledTimes(2);
  expect(oldFinder.trace).not.toHaveBeenCalled();
  expect(oldTrace.trace).not.toHaveBeenCalled();
  expect(phoneOnly.trace).toHaveBeenCalledTimes(1);
  expect(phoneOnly.trace.mock.calls[0][0].requestedFields).toEqual(["phone"]);
  expect(emailOnly.trace).toHaveBeenCalledTimes(1);
  expect(emailOnly.trace.mock.calls[0][0].requestedFields).toEqual(["email"]);
  expect(result.find(r => r.field === "email")?.source).toBe("enformion");
  expect(result.find(r => r.field === "phone")?.source).toBe("usaskips");
  expect(phoneOnly.fields).toEqual(["email", "phone"]);
});

test("an empty paid scope still accepts free and archived evidence and verifies the email", async () => {
  const local = { ...vendor("permits", { emails: [email] }), free: true };
  const archive = { ...vendor("saved-contact", both), free: true };
  const paid = vendor("leadmagic", both, ["email"]);
  const options = setup(scopeRetryVendors([local, paid], { phone: [], email: [] }), { reuse: [archive] });
  const freeCheck = vi.fn<Options["freeCheck"]>(async () => ({ verdict: "valid" }));
  const result = await contactWaterfall({ ...options, freeCheck });
  expect(result.find(r => r.field === "email")?.source).toBe("permits");
  expect(result.find(r => r.field === "phone")?.source).toBe("saved-contact");
  expect(freeCheck).toHaveBeenCalledTimes(1);
  expect(paid.trace).not.toHaveBeenCalled();
});

test("an unrestricted sibling may use an old vendor without filling the restricted field", async () => {
  const phone = vendor("tracerfy", both);
  const email = vendor("leadmagic", both, ["email"]);
  const options = setup(scopeRetryVendors([phone, email], { email: [] }));
  const result = await contactWaterfall(options);
  expect(phone.trace.mock.calls[0][0].requestedFields).toEqual(["phone"]);
  expect(email.trace).not.toHaveBeenCalled();
  expect(result.find(r => r.field === "email")?.source).toBeUndefined();
  expect(result.find(r => r.field === "phone")?.source).toBe("tracerfy");
});

test.each(["phone", "email"] as const)(
  "a free %s is kept and the paid request asks only for the other field",
  async (resolved) => {
    const next = vendor("millionphones", both);
    const missing = resolved === "phone" ? "email" : "phone";
    const result = await contactWaterfall({
      ...setup([next]),
      linked: async () => (resolved === "phone" ? { phones: [phone] } : { emails: [email] }),
    });
    expect(next.trace).toHaveBeenCalledTimes(1);
    expect(next.trace.mock.calls[0][0].requestedFields).toEqual([missing]);
    expect(result.find((r) => r.field === resolved)?.source).toBe("linked");
    expect(result.find((r) => r.field === missing)?.source).toBe("millionphones");
  },
);

test("historical results satisfy both gaps without a paid lookup or another discovery round", async () => {
  const next = vendor("usaskips"),
    linked = vi.fn(async () => ({}));
  const result = await contactWaterfall({
    ...setup([next], { reuse: [{ ...vendor("saved-contact", both), free: true }] }),
    linked,
  });
  expect(result.map((r) => r.source)).toEqual(["saved-contact", "saved-contact"]);
  expect(next.trace).not.toHaveBeenCalled();
  expect(linked).not.toHaveBeenCalled();
});

test.each(["note", "balance", "402"] as const)(
  "a source out of credit via %s does not hold up the next one",
  async (mode) => {
    const first = vendor("tracerfy"),
      last = vendor("enformion", both);
    if (mode === "402") first.trace.mockRejectedValue(Error("HTTP 402"));
    const held: Vendor = {
      ...first,
      ...(mode === "note" && { skipNote: CREDIT_WAIT }),
      ...(mode === "balance" && { creditReady: async () => false }),
    };
    const out = await contactWaterfall(setup([last, held]));
    expect(first.trace).toHaveBeenCalledTimes(mode === "402" ? 1 : 0);
    expect(last.trace).toHaveBeenCalledTimes(1);
    expect(
      out.some((r) =>
        r.tries.some((t) => t.source === "tracerfy" && (t.note === CREDIT_WAIT || t.outcome === "error")),
      ),
    ).toBe(true);
    expect(out.every((r) => r.source === "enformion")).toBe(true);
  },
);

test("a disconnected source can be skipped, but rejected identities never enter the verifier or results", async () => {
  const first = vendor("usaskips"),
    wrong = vendor("skipreach", both),
    last = vendor("enformion");
  const reject = vi.fn<ContactPlan["accept"]>(async () => ({}));
  const freeCheck = vi.fn<Options["freeCheck"]>(async () => ({ verdict: "valid" }));
  const result = await contactWaterfall({
    ...setup([{ ...first, connected: false }, wrong, last], { accept: reject }),
    freeCheck,
  });
  expect(first.trace).not.toHaveBeenCalled();
  expect(wrong.trace).toHaveBeenCalledTimes(1);
  expect(reject).toHaveBeenCalledWith(
    expect.objectContaining({ person: input.person }),
    both,
    expect.arrayContaining(["phone", "email"]),
  );
  expect(freeCheck).not.toHaveBeenCalled();
  expect(result.every((r) => !r.source && !r.found.phones && !r.found.emails)).toBe(true);
});

test("a result held for identity review keeps the free phone and moves on to the next source", async () => {
  const first = vendor("skipreach"),
    last = vendor("tracerfy", both);
  first.trace.mockRejectedValue(new ReceiptUnavailable("review"));
  const result = await contactWaterfall({
    ...setup([last, first], { targets: () => [{ input }, { input: alternate }] }),
    linked: async () => ({ phones: [phone] }),
  });
  // Each officer is a separate request to that source.
  expect(first.trace).toHaveBeenCalledTimes(2);
  expect(last.trace).toHaveBeenCalledTimes(1);
  expect(result.find((r) => r.field === "phone")).toMatchObject({ source: "linked", found: { phones: [phone] } });
  expect(result.find((r) => r.field === "email")?.source).toBe("tracerfy");
});

test("a free-search cooldown blocks both paid verification and contact purchases", async () => {
  const next = vendor("usaskips", both);
  let hold: string | undefined;
  const options = setup([next]);
  const result = await contactWaterfall({
    ...options,
    hold: () => hold,
    freeCheck: async () => ({ verdict: "pause" }),
    linked: async () => {
      hold = "Free source rate limit";
      return both;
    },
  });
  expect(options.verifier.verify).not.toHaveBeenCalled();
  expect(next.trace).not.toHaveBeenCalled();
  expect(result.find((r) => r.field === "phone")?.source).toBe("linked");
  expect(result.find((r) => r.field === "email")?.source).toBeUndefined();
});

test("a deferred free email is verified once, after discovery and before any new finder purchase", async () => {
  const next = vendor("leadmagic", both, ["email"]);
  const calls: string[] = [];
  const verify = vi.fn(async () => {
    calls.push("verify");
    return "valid" as const;
  });
  const result = await contactWaterfall({
    ...setup([next]),
    fields: ["email"],
    linked: async () => ({ emails: [email] }),
    ocean: async () => {
      calls.push("ocean");
      return { emails: [{ ...email, email: email.email.toUpperCase() }] };
    },
    freeCheck: async () => ({ verdict: "pause" }),
    verifier: { name: "zerobounce", connected: true, verify },
  });
  expect(calls).toEqual(["ocean", "verify"]);
  expect(next.trace).not.toHaveBeenCalled();
  expect(result[0]).toMatchObject({ source: "linked", found: { emails: [{ ...email, verified: true }] } });
});

test("unavailable verification holds a deferred mailbox rather than paying for another", async () => {
  const next = vendor("leadmagic", both, ["email"]);
  const result = await contactWaterfall({
    ...setup([next]),
    fields: ["email"],
    linked: async () => ({ emails: [email] }),
    freeCheck: async () => ({ verdict: "pause" }),
    verifier: { name: "zerobounce", connected: false, verify: vi.fn() },
  });
  expect(next.trace).not.toHaveBeenCalled();
  expect(result[0].source).toBeUndefined();
  expect(result[0].errors.length).toBeGreaterThan(0);
});

test("an invalid first mailbox cannot let a later unverified answer trigger more email purchases", async () => {
  const bad = vendor("leadmagic", { emails: [{ ...email, email: "invalid@example.com" }] }, ["email"]);
  const waiting = vendor("skipreach", both),
    next = vendor("tracerfy", both);
  const verify = vi.fn(async (address: string) => {
    if (address === "invalid@example.com") return "invalid" as const;
    throw Error("Unavailable");
  });
  const result = await contactWaterfall({
    ...setup([bad, waiting, next]),
    freeCheck: async () => ({ verdict: "pause" }),
    verifier: { name: "zerobounce", connected: true, verify },
  });
  expect(verify).toHaveBeenCalledTimes(2);
  expect(waiting.trace).toHaveBeenCalledTimes(1);
  expect(next.trace).not.toHaveBeenCalled();
  expect(result.find((r) => r.field === "phone")?.source).toBe("skipreach");
  expect(result.find((r) => r.field === "email")?.source).toBeUndefined();
});

test("a saved reply saying not to pursue the person stops every purchase", async () => {
  const later = vendor("tracerfy", both);
  const options = setup([later], {stop: true});
  const results = await contactWaterfall(options);
  expect(later.trace).not.toHaveBeenCalled();
  for (const result of results) {
    expect(result.source).toBeUndefined();
    expect(result.errors.join(" ")).toContain("saved reply");
  }
});

test("a source that fails does not hold up the ones after it, and one still in line does", async () => {
  const broken = vendor("usaskips"), next = vendor("tracerfy", both);
  broken.trace.mockRejectedValue(Error("HTTP 504"));
  const out = await contactWaterfall(setup([broken, next]));
  expect(broken.trace).toHaveBeenCalledTimes(1);
  expect(out.every(r => r.source === "tracerfy")).toBe(true);
  const waiting = vendor("usaskips"), later = vendor("tracerfy", both);
  waiting.trace.mockRejectedValue(Error(TURN_MISSED));
  await contactWaterfall(setup([waiting, later]));
  expect(later.trace).not.toHaveBeenCalled();
});
