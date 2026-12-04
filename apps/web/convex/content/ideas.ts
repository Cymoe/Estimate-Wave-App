// The Content tab (Ops → Content): videos worth copying the shape of, the owner's own video ideas, a script for each
// written from the app's real numbers, and how each did once posted. Staff only. Nothing here posts anywhere.
import { v } from "convex/values";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import { fail, nowIso, requireStaff } from "../lib/access";
import { callClaude } from "../lib/claude";
import { factsFrom, partsOf, platformOf, scriptProblems, scriptPrompt, scriptText, SEED_IDEAS, type AdNumbers } from "../lib/content";
import { contentStatus } from "./tables";

const clean = (s: string | undefined, max: number) => (s ?? "").trim().replace(/\s+/g, " ").slice(0, max);

/** Everything on the tab: examples newest first, ideas in the order they were added. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const examples = await ctx.db.query("contentExamples").order("desc").take(300);
    const ideas = await ctx.db.query("contentIdeas").order("asc").take(500);
    return {
      examples: examples.map((e) => ({ id: e._id, url: e.url, platform: e.platform, hook: e.hook, why: e.why ?? null, createdAt: e.createdAt })),
      ideas: ideas.map((i) => ({
        id: i._id,
        title: i.title,
        notes: i.notes ?? null,
        script: i.script ?? null,
        scriptProblems: i.scriptProblems ?? [],
        exampleId: i.exampleId ?? null,
        status: i.status,
        postUrl: i.postUrl ?? null,
        dms: i.dms ?? 0,
        updatedAt: i.updatedAt,
      })),
      // The starter ideas are offered until they've been added once.
      canSeed: !ideas.some((i) => i.seeded),
    };
  },
});

export const addExample = mutation({
  args: { url: v.string(), hook: v.string(), why: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await requireStaff(ctx);
    const url = args.url.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) fail("INVALID", "Paste the video's full link, starting with https://");
    const hook = clean(args.hook, 300);
    if (!hook) fail("INVALID", "Say what the hook was: what they said or showed in the first seconds");
    return await ctx.db.insert("contentExamples", { url, platform: platformOf(url), hook, why: clean(args.why, 500) || undefined, addedBy: user._id, createdAt: nowIso() });
  },
});

export const removeExample = mutation({
  args: { id: v.id("contentExamples") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    // Ideas that copied its shape keep their script; they just stop pointing at it.
    for (const i of await ctx.db.query("contentIdeas").take(500)) if (i.exampleId === id) await ctx.db.patch(i._id, { exampleId: undefined });
    await ctx.db.delete(id);
    return null;
  },
});

export const addIdea = mutation({
  args: { title: v.string(), notes: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireStaff(ctx);
    const title = clean(args.title, 160);
    if (!title) fail("INVALID", "Give the video a title");
    const now = nowIso();
    return await ctx.db.insert("contentIdeas", { title, notes: clean(args.notes, 1500) || undefined, status: "idea", createdAt: now, updatedAt: now });
  },
});

/** The tactics already done in the app, as ideas: once. */
export const seedIdeas = mutation({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    if ((await ctx.db.query("contentIdeas").take(500)).some((i) => i.seeded)) return { added: 0 };
    const now = nowIso();
    for (const s of SEED_IDEAS) await ctx.db.insert("contentIdeas", { ...s, status: "idea", seeded: true, createdAt: now, updatedAt: now });
    return { added: SEED_IDEAS.length };
  },
});

export const updateIdea = mutation({
  args: {
    id: v.id("contentIdeas"),
    title: v.optional(v.string()),
    notes: v.optional(v.string()),
    script: v.optional(v.string()),
    exampleId: v.optional(v.union(v.id("contentExamples"), v.null())),
    status: v.optional(contentStatus),
    postUrl: v.optional(v.string()),
    dms: v.optional(v.number()),
  },
  handler: async (ctx, { id, ...args }) => {
    await requireStaff(ctx);
    const idea = await ctx.db.get(id);
    if (!idea) fail("NOT_FOUND", "That idea is gone");
    const patch: Record<string, unknown> = { updatedAt: nowIso() };
    if (args.title !== undefined) {
      const title = clean(args.title, 160);
      if (!title) fail("INVALID", "Give the video a title");
      patch.title = title;
    }
    if (args.notes !== undefined) patch.notes = clean(args.notes, 1500) || undefined;
    // A script edited by hand is the owner's own: the checks' notes no longer apply.
    if (args.script !== undefined) Object.assign(patch, { script: args.script.trim().slice(0, 3000) || undefined, scriptProblems: undefined });
    if (args.exampleId !== undefined) {
      if (args.exampleId && !(await ctx.db.get(args.exampleId))) fail("NOT_FOUND", "That example is gone");
      patch.exampleId = args.exampleId ?? undefined;
    }
    if (args.status !== undefined) patch.status = args.status;
    if (args.postUrl !== undefined) {
      const url = args.postUrl.trim();
      if (url && !/^https?:\/\/\S+$/i.test(url)) fail("INVALID", "Paste the post's full link, starting with https://");
      patch.postUrl = url || undefined;
    }
    if (args.dms !== undefined) {
      if (!Number.isInteger(args.dms) || args.dms < 0) fail("INVALID", "DMs is a whole number");
      patch.dms = args.dms;
    }
    await ctx.db.patch(id, patch);
    return null;
  },
});

export const removeIdea = mutation({
  args: { id: v.id("contentIdeas") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    await ctx.db.delete(id);
    return null;
  },
});

/** What a script is written from: the idea, the example it copies, checked to be staff's. */
export const forScript = internalQuery({
  args: { id: v.id("contentIdeas") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const idea = await ctx.db.get(id);
    if (!idea) return null;
    const example = idea.exampleId ? await ctx.db.get(idea.exampleId) : null;
    return { title: idea.title, notes: idea.notes, example: example ? { hook: example.hook, why: example.why } : null };
  },
});

export const saveScript = internalMutation({
  args: { id: v.id("contentIdeas"), script: v.string(), problems: v.array(v.string()) },
  handler: async (ctx, { id, script, problems }) => {
    if (!(await ctx.db.get(id))) return null;
    await ctx.db.patch(id, { script, scriptProblems: problems.length ? problems : undefined, updatedAt: nowIso() });
    return null;
  },
});

/** How many tries a script gets to pass its checks before it is saved with its problems shown. */
const SCRIPT_TRIES = 2;

/**
 * Writes the idea's script with Claude, from its notes and the ads' real numbers (Ops → Ads → Live), in the shape
 * of its example if it has one. A script that says a number the app can't back, or promises results, is asked for
 * again once; if it still fails, it is saved with what's wrong shown, for the owner to fix before filming.
 */
export const writeScript = action({
  args: { id: v.id("contentIdeas") },
  handler: async (ctx, { id }): Promise<{ script: string; problems: string[] }> => {
    const idea = await ctx.runQuery(internal.content.ideas.forScript, { id });
    if (!idea) fail("NOT_FOUND", "That idea is gone");
    if (!process.env.ANTHROPIC_API_KEY) fail("INVALID", "Scripts need the Claude key, which isn't set up");
    const rows = await ctx.runQuery(api.ads.live, {});
    const numbers: AdNumbers = { running: 0, spendCents: 0, leads: 0, estimates: 0, jobs: 0, jobCents: 0 };
    for (const r of rows) {
      if (r.status === "live") numbers.running += 1;
      numbers.spendCents += r.total?.spendCents ?? 0;
      numbers.leads += r.intake.leads;
      numbers.estimates += r.intake.estimates;
      numbers.jobs += r.intake.jobs;
      numbers.jobCents += r.intake.jobCents;
    }
    const facts = factsFrom(numbers);
    const allowed = [...facts, idea.title, idea.notes ?? ""];
    let problems: string[] = [];
    let script = "";
    for (let i = 0; i < SCRIPT_TRIES; i++) {
      const { content } = await callClaude({ max_tokens: 1200, ...scriptPrompt({ title: idea.title, notes: idea.notes }, facts, idea.example, problems) });
      const text = content.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n");
      script = scriptText(partsOf(text));
      problems = scriptProblems(script, allowed);
      if (!problems.length) break;
    }
    await ctx.runMutation(internal.content.ideas.saveScript, { id: id as Id<"contentIdeas">, script, problems });
    return { script, problems };
  },
});
