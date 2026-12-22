import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mailboxChecks } from "./lib/contactWaterfall";
import {
  checkEmails, checkPhonesWith, guarded, phoneCheckers, ReceiptUnavailable, vendors, verifier, waterfall,
  type TraceInput, type Vendor,
} from "./lib/skipTrace";

const owner: TraceInput = {
  name: "Test LLC", company: "Test LLC", mailing: {},
  property: { address: "42 Example St", city: "Midland", state: "TX" },
};
const officer = { name: "Jo Example", source: "filing" };
const env = {
  TRACERFY_API_KEY: "mock", ENFORMION_AP_NAME: "mock", ENFORMION_AP_PASSWORD: "mock",
  ZEROBOUNCE_API_KEY: "mock", TRESTLE_API_KEY: "mock", TWILIO_ACCOUNT_SID: "mock", TWILIO_AUTH_TOKEN: "mock",
};
const unavailable = async (): Promise<never> => { throw new ReceiptUnavailable(); };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("one paid transport sees the newly resolved officer for a bundled contact trace", async () => {
  const filing: Vendor = {
    name: "filing", connected: true, free: true, fields: ["person"], trace: async () => ({ person: officer }),
  };
  const send = vi.fn(async () => Response.json({ hit: false }));
  const paid = vi.fn(() => send);
  const stack = vendors({ TRACERFY_API_KEY: "mock" }, fetch, fetch, paid);
  await waterfall(owner, [filing, ...stack], ["phone", "person", "email"]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(paid).toHaveBeenCalledWith("tracerfy", false, { ...owner, person: officer });
});

test("storage failures never repeat a GET or advance to another paid contact provider", async () => {
  const send = vi.fn(unavailable);
  const wait = vi.fn(async () => {});
  await expect(guarded(send, 1000, wait)("https://fixture.example")).rejects.toThrow(ReceiptUnavailable);
  expect(wait).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  const paid = vi.fn(() => unavailable);
  await expect(waterfall({ ...owner, person: officer }, vendors(env, fetch, fetch, paid), ["email", "phone"]))
    .rejects.toThrow(ReceiptUnavailable);
  expect(paid).toHaveBeenCalledTimes(1);
});

test("a late storage error is never converted to a timeout that schedules another lookup", async () => {
  const late: typeof fetch = async (_url, init) => {
    await new Promise<void>(resolve => init!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    throw new ReceiptUnavailable();
  };
  await expect(guarded(late, 1)("https://fixture.example", { method: "POST" })).rejects.toThrow(ReceiptUnavailable);
});

test("both email verification paths and the phone checker stop on unavailable storage", async () => {
  const send = vi.fn(unavailable);
  const mail = verifier(env, fetch, () => send);
  const emails = [{ email: "jo@example.com", source: "fixture" }];
  const checks = mailboxChecks(async () => ({ verdict: "pause" }), mail, async () => true);
  await expect(checks.check(emails, false, true)).rejects.toThrow(ReceiptUnavailable);
  await expect(checkEmails(emails, mail)).rejects.toThrow(ReceiptUnavailable);
  const lines = phoneCheckers(env, fetch, () => send);
  await expect(checkPhonesWith([{ number: "4325550101", source: "fixture", type: "mobile" }], lines, []))
    .rejects.toThrow(ReceiptUnavailable);
  expect(send).toHaveBeenCalledTimes(3);
});

test("a held household reply cannot erase a decision maker found earlier in the same pass", async () => {
  const filing: Vendor = {
    name: "filing", connected: true, free: true, fields: ["person"], trace: async () => ({ person: officer }),
  };
  const trace: Vendor = {
    name: "tracerfy", connected: true, fields: ["email", "phone"],
    trace: async () => { throw new ReceiptUnavailable("review"); },
  };
  const outcomes = await waterfall(owner, [filing, trace], ["person", "phone", "email"]);
  expect(outcomes.find(o => o.field === "person")?.found.person).toEqual(officer);
  for (const o of outcomes.filter(o => o.field !== "person")) {
    expect(o.source).toBeUndefined();
    expect(o.errors.join(" ")).toMatch(/review/);
  }
});
