#!/usr/bin/env node
// Runs the tall-video safe-zone check on a props file by hand: node scripts/safe-check.mjs --props file.json
import { bundle } from "@remotion/bundler";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkTall } from "./safe-zones.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[process.argv.indexOf("--props") + 1];
const props = JSON.parse(await readFile(file, "utf8"));
const serveUrl = await bundle({ entryPoint: path.join(root, "src", "index.ts"), publicDir: path.join(root, "public") });
const folder = "jobs/check";
const dir = path.join(serveUrl, "public", folder);
await mkdir(dir, { recursive: true });
const rows = [];
const why = await checkTall({ props, serveUrl, dir, folder, browserExecutable: process.env.ADS_BROWSER || undefined, report: (r) => rows.push(r) });
for (const r of rows) console.log(`${r.what.padEnd(14)} frame ${String(r.frame).padStart(4)}  top ${r.top.toFixed(2)}  bottom ${r.bottom.toFixed(2)}`);
console.log(why ? `REFUSED: ${why}` : "CLEAR");
