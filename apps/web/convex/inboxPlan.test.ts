import { describe, expect, it } from "vitest";
import { planFollowUp, requestsStop } from "./lib/inboxPlan";

type Input = Parameters<typeof planFollowUp>[0];
type Event = Input["events"][number];
const plan = (events: Event[], overrides: Partial<Input> = {}) =>
  planFollowUp({
    today: "2027-01-08",
    name: "Example Properties",
    sender: "Sam",
    business: "Example Services",
    restricted: false,
    paused: false,
    done: false,
    events,
    ...overrides,
  });
const call: Event = { channel: "call", at: "2027-01-09T05:59:00Z", status: "no_answer", direction: "out", body: "" };
const email: Event = { ...call, channel: "email", status: "Sent", body: "Reply STOP to unsubscribe." };
const reply: Event = { ...email, at: "2027-01-09T06:15:00Z", direction: "in", status: "Reply", body: "Who do I contact?" };

describe("Review-only agent", () => {
  it("prepares a named opener for an introduction, even with just an internal note", () => {
    const result = plan([{ ...call, direction: "internal", channel: "note", body: "Vendor research" }]);
    expect(result).toMatchObject({ state: "new", channel: "call" });
    expect(result.suggestion).toContain("Sam with Example Services");
    expect(result.suggestion).toContain("Example Properties");
    expect(result.due).toBeUndefined();
  });

  it("does not infer activity from a draft or a delivery still in progress", () => {
    const result = plan([{ ...email, draft: true, status: "Draft" }]);
    expect(result).toMatchObject({ state: "review", channel: "email" });
    expect(result.due).toBeUndefined();
    for (const status of ["Scheduled", "Sending", "Waiting", "Failed", "Paused"]) {
      expect(plan([{ ...email, direction: "internal", status }])).toMatchObject({ state: "review" });
    }
  });

  it("uses the Central calendar when UTC is already Saturday", () => {
    expect(plan([call])).toMatchObject({ state: "planned", due: "2027-01-11" });
    expect(plan([call], { today: "2027-01-11" })).toMatchObject({ state: "due", due: "2027-01-11" });
    expect(plan([{ ...call, status: "Left voicemail" }])).toMatchObject({ state: "planned", due: "2027-01-12" });
    expect(plan([email])).toMatchObject({ state: "planned", due: "2027-01-12" });
    expect(plan([{ ...email, channel: "text", status: "Sent from phone" }])).toMatchObject({ state: "planned", due: "2027-01-12" });
  });

  it("uses local dates across daylight saving time and preserves date-only events", () => {
    expect(plan([{ ...call, at: "2027-03-12" }]).due).toBe("2027-03-15");
    expect(plan([{ ...call, at: "2027-03-16T04:45:00Z" }]).due).toBe("2027-03-16");
  });

  it("holds replies for a person, regardless of order, tied timestamps or later draft edits", () => {
    const draft = { ...email, draft: true, at: "2027-01-13T14:00:00Z" };
    const messages = [reply, draft, email];
    expect(plan(messages)).toMatchObject({ state: "review", title: "Review the reply" });
    expect(messages[0]).toBe(reply);
    expect(plan([email, { ...reply, at: email.at }]).state).toBe("review");
    expect(plan([email, { ...reply, channel: "text", body: "Please send pricing." }]).suggestion).toBeUndefined();
    expect(plan([{ ...call, direction: "in", status: "no-answer" }]).title).toMatch(/missed call/);
    expect(plan([{ ...call, status: "Interested" }]).state).toBe("review");
    expect(plan([{ ...call, at: "unknown" }]).state).toBe("review");
  });

  it("never drafts a reply to an automatic response", () => {
    const auto = plan([email, { ...reply, subject: "Automatic reply: Vendor details" }]);
    expect(auto).toMatchObject({ state: "review", title: "Check the automatic reply" });
    expect(auto.suggestion).toBeUndefined();
  });

  it("offers a draft only for a direct vendor email request and keeps it separate from quoted text", () => {
    const vendor = { ...reply, body: "Could you please share your vendor packet? Visit https://example.org" };
    const result = plan([vendor]);
    expect(result).toMatchObject({ state: "review", channel: "email" });
    expect(result.suggestion).toContain("vendor application");
    expect(result.suggestion).not.toMatch(/https|attached/i);
    expect(plan([vendor, { ...email, at: vendor.at, draft: true }]).suggestion).toBeUndefined();
    expect(plan([{ ...vendor, channel: "text" }]).suggestion).toBeUndefined();
    expect(plan([{ ...vendor, subject: "Automatic reply" }]).suggestion).toBeUndefined();
    expect(plan([{ ...vendor, body: "Send your vendor packet and your prices." }]).suggestion).toBeUndefined();
    expect(plan([{ ...vendor, body: "No.\n> Please send your vendor packet." }]).suggestion).toBeUndefined();
  });

  it("offers a review draft only for a due sent email", () => {
    const due = { today: "2027-01-12" };
    expect(plan([email], due)).toMatchObject({ state: "due", channel: "email", suggestion: expect.stringContaining("earlier email") });
    expect(plan([email]).suggestion).toBeUndefined();
    expect(plan([email, reply], due).suggestion).toBeUndefined();
    expect(plan([{ ...email, channel: "text" }], due).suggestion).toBeUndefined();
    expect(plan([email, { ...email, draft: true }], due).suggestion).toBeUndefined();
  });

  it("honors manual control over suggestions but never over a restriction", () => {
    const manual = { due: "2027-01-14", task: "Confirm the walkthrough" };
    expect(plan([reply], manual)).toMatchObject({ state: "planned", title: manual.task, due: manual.due });
    expect(plan([], { ...manual, today: "2027-01-15" }).state).toBe("due");
    expect(plan([email], { ...manual, done: true }).state).toBe("done");
    expect(plan([email], { ...manual, paused: true }).state).toBe("paused");
    expect(plan([], { ...manual, restricted: true }).state).toBe("blocked");
    expect(plan([{ ...reply, body: "Please remove me from your list." }, email], manual).state).toBe("blocked");
    for (const status of ["Don't call again", "do_not_call", "wrong_number", "Not interested", "Opted out", "stopped"]) {
      expect(plan([{ ...call, status }], { ...manual, paused: true }).state).toBe("blocked");
    }
  });
});

describe("Opt-out recognition", () => {
  it("recognizes STOP commands and explicit natural language requests", () => {
    for (const body of [
      "STOP",
      "stopALL!",
      "Revoke",
      "Quit.",
      "end",
      "CANCEL",
      "Opt-out",
      "Unsubscribe",
      "Please stop texting me",
      "Don't contact us again",
      "Take me off your list",
      "STOP\nThanks",
      "No more calls.",
    ]) {
      expect(requestsStop(body), body).toBe(true);
    }
  });
  it("distinguishes a refusal from quoted history or a request for a visit", () => {
    for (const body of [
      "Can you stop by?",
      "Please cancel my appointment.",
      "Yes!\n> Please stop texting me",
      "When?\nOn Monday someone wrote:\nUnsubscribe",
    ]) {
      expect(requestsStop(body), body).toBe(false);
    }
  });
});
