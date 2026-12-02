import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { setup, signUp } from "../test.setup";
import { GROWTH_LINE, SEED_IDEAS, factsFrom, partsOf, platformOf, scriptProblems, scriptText } from "../lib/content";

// Claude, played from a list of answers: each call takes the next one and records what it was asked.
const claude = vi.hoisted(() => ({ answers: [] as string[], asked: [] as Array<{ system: string; messages: Array<{ content: string }> }> }));
vi.mock("../lib/claude", () => ({
  MODEL: "test-model",
  callClaude: async (body: { system: string; messages: Array<{ content: string }> }) => {
    claude.asked.push(body);
    const text = claude.answers.shift();
    if (text === undefined) throw new Error("fake Claude: no answer left");
    return { content: [{ type: "text", text }], stop_reason: "end_turn" };
  },
}));

afterEach(() => {
  claude.answers = [];
  claude.asked = [];
  vi.unstubAllEnvs();
});

const GOOD = (say: string) => scriptText({ HOOK: "My painting ads were sounding like a robot.", SHOW: "The old ad, then the new one.", SAY: say, END: GROWTH_LINE });

describe("the rules", () => {
  test("a link's platform; the ads' numbers in words, with costs only when they can be worked out", () => {
    expect(platformOf("https://www.tiktok.com/@a/video/1")).toBe("TikTok");
    expect(platformOf("https://www.instagram.com/reel/x")).toBe("Instagram");
    expect(platformOf("https://youtu.be/x")).toBe("YouTube");
    expect(platformOf("https://x.com/a/status/1")).toBe("X");
    expect(platformOf("not a link")).toBe("Link");
    expect(factsFrom({ running: 6, spendCents: 30000, leads: 12, estimates: 4, jobs: 1, jobCents: 650000 })).toEqual([
      "Ads running now: 6",
      "Spent on ads so far: $300",
      "Leads from the ads: 12",
      "Cost per lead: $25",
      "Estimates booked from those leads: 4",
      "Cost per estimate: $75",
      "Jobs sold from those leads: 1, worth $6,500",
    ]);
    expect(factsFrom({ running: 0, spendCents: 0, leads: 0, estimates: 0, jobs: 0, jobCents: 0 }).join(" ")).not.toContain("Cost per");
  });

  test("a script needs its four parts and the GROWTH line, says only numbers it was given, and promises nothing", () => {
    const allowed = ["Spent on ads so far: $300", "Cost per lead: $25"];
    expect(scriptProblems(GOOD("I spent $300 and paid $25 a lead. [cost per estimate] next week. 3 things changed."), allowed)).toEqual([]);
    expect(scriptProblems(GOOD("I got 47 leads at $12 each."), allowed)).toEqual(["numbers the app can't back: 47, 12 (use a [blank] instead)"]);
    expect(scriptProblems(GOOD("This will double your jobs, guaranteed."), allowed)).toEqual(["promises results"]);
    expect(scriptProblems("HOOK: hi\nSAY: body\nEND: DM me", allowed)).toEqual(["no SHOW line", `the END line must be exactly: ${GROWTH_LINE}`]);
    // Read back from an answer with bold labels and a stray line.
    expect(partsOf("Here you go\n**HOOK:** one\nSHOW: two\nSAY: three\nEND: four")).toEqual({ HOOK: "one", SHOW: "two", SAY: "three", END: "four" });
  });
});

describe("the Content tab", () => {
  test("staff only; examples by link with their hook; ideas added, seeded once, edited, tracked and removed", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.query(api.content.ideas.list, {})).rejects.toThrow();
    await expect(company.as.mutation(api.content.ideas.addIdea, { title: "x" })).rejects.toThrow();

    expect(await owner.as.query(api.content.ideas.list, {})).toEqual({ examples: [], ideas: [], canSeed: true });
    await expect(owner.as.mutation(api.content.ideas.addExample, { url: "tiktok video", hook: "x" })).rejects.toThrow("full link");
    await expect(owner.as.mutation(api.content.ideas.addExample, { url: "https://www.tiktok.com/@a/video/1", hook: "  " })).rejects.toThrow("hook");
    const exampleId = await owner.as.mutation(api.content.ideas.addExample, { url: "https://www.tiktok.com/@a/video/1", hook: "I lost $10k on ads", why: "a money loss in the first line" });

    expect(await owner.as.mutation(api.content.ideas.seedIdeas, {})).toEqual({ added: SEED_IDEAS.length });
    expect(await owner.as.mutation(api.content.ideas.seedIdeas, {})).toEqual({ added: 0 });
    const own = await owner.as.mutation(api.content.ideas.addIdea, { title: "  My first week of numbers ", notes: "Week one." });
    let tab = await owner.as.query(api.content.ideas.list, {});
    expect(tab.canSeed).toBe(false);
    expect(tab.examples).toMatchObject([{ platform: "TikTok", hook: "I lost $10k on ads", why: "a money loss in the first line" }]);
    expect(tab.ideas).toHaveLength(SEED_IDEAS.length + 1);
    expect(tab.ideas.at(-1)).toMatchObject({ id: own, title: "My first week of numbers", status: "idea", dms: 0, script: null });

    await owner.as.mutation(api.content.ideas.updateIdea, { id: own, exampleId, status: "posted", postUrl: "https://www.instagram.com/reel/x", dms: 3 });
    await expect(owner.as.mutation(api.content.ideas.updateIdea, { id: own, dms: -1 })).rejects.toThrow("whole number");
    await expect(owner.as.mutation(api.content.ideas.updateIdea, { id: own, postUrl: "reel" })).rejects.toThrow("full link");
    expect((await owner.as.query(api.content.ideas.list, {})).ideas.at(-1)).toMatchObject({ exampleId, status: "posted", postUrl: "https://www.instagram.com/reel/x", dms: 3 });

    // Removing the example leaves the idea, no longer pointing at it.
    await owner.as.mutation(api.content.ideas.removeExample, { id: exampleId });
    tab = await owner.as.query(api.content.ideas.list, {});
    expect(tab.examples).toEqual([]);
    expect(tab.ideas.at(-1)!.exampleId).toBeNull();
    await owner.as.mutation(api.content.ideas.removeIdea, { id: own });
    expect((await owner.as.query(api.content.ideas.list, {})).ideas).toHaveLength(SEED_IDEAS.length);
  });

  test("a script is written from the idea, its example and the ads' real numbers; one that says an unbacked number is asked again, then saved with what's wrong", async () => {
    const t = setup();
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const exampleId = await owner.as.mutation(api.content.ideas.addExample, { url: "https://youtu.be/x", hook: "Here's what $500 of ads got me", why: "a real number up front" });
    const id = await owner.as.mutation(api.content.ideas.addIdea, { title: "Judge ads by cost per estimate", notes: "We run 6 ads." });
    await owner.as.mutation(api.content.ideas.updateIdea, { id, exampleId });

    claude.answers.push(GOOD("We run 6 ads and got [leads] leads."));
    const first = await owner.as.action(api.content.ideas.writeScript, { id });
    expect(first.problems).toEqual([]);
    expect(partsOf(first.script).END).toBe(GROWTH_LINE);
    const asked = claude.asked[0];
    expect(asked.system).toContain("painting company owner");
    expect(asked.system).toContain(GROWTH_LINE);
    expect(asked.messages[0].content).toContain("Judge ads by cost per estimate");
    expect(asked.messages[0].content).toContain("We run 6 ads.");
    expect(asked.messages[0].content).toContain("Spent on ads so far: $0");
    expect(asked.messages[0].content).toContain("Here's what $500 of ads got me");
    expect((await owner.as.query(api.content.ideas.list, {})).ideas[0]).toMatchObject({ script: first.script, scriptProblems: [] });

    // A number nothing backs: asked again with the problem named, and still wrong, saved with it shown.
    claude.answers.push(GOOD("We got 47 leads."), GOOD("We got 52 leads."));
    const second = await owner.as.action(api.content.ideas.writeScript, { id });
    expect(claude.asked[2].messages[0].content).toContain("numbers the app can't back: 47");
    expect(second.problems).toEqual(["numbers the app can't back: 52 (use a [blank] instead)"]);
    expect((await owner.as.query(api.content.ideas.list, {})).ideas[0].scriptProblems).toEqual(second.problems);
    // Edited by hand, it's the owner's own: the notes go.
    await owner.as.mutation(api.content.ideas.updateIdea, { id, script: GOOD("We got [leads] leads.") });
    expect((await owner.as.query(api.content.ideas.list, {})).ideas[0].scriptProblems).toEqual([]);

    // Without the key it says so; a company can't ask.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(owner.as.action(api.content.ideas.writeScript, { id })).rejects.toThrow("Claude key");
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.action(api.content.ideas.writeScript, { id })).rejects.toThrow();
  });
});
