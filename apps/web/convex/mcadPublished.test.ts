import { expect, test } from "vitest";
import { readAttorneyArchive } from "./lib/mcadAttorney";
import { Unreadable } from "./lib/sheet";

// CI on the public-format test branch only. No live app access. Never print record data.
test("parse the March 2026 posting for review", async () => {
  const source = await fetch('https://midcad.org/wp-content/uploads/2026/03/2025-AND-PRIOR-DELQ-ATTORNEY-FILE.zip',{redirect:"error",signal:AbortSignal.timeout(45000)});
  expect(source.ok).toBe(true);
  const zip = new Uint8Array(await source.arrayBuffer());
  let result;
  try { result=await readAttorneyArchive(zip,2025); }
  catch(e) {throw Error("FAIL: "+ (e instanceof Unreadable?e.message:"failed reading MCAD data"))}
  const {file,principal,fileDate}=result;
  const rows=file.rows;
  console.log("Review result", JSON.stringify({records:file.read,accounts:rows.length,principal,fileDate,older:rows.filter(x=>(x.yearsOwed??0)>1).length}));
  expect(file.read).toBe(200854);
  expect(rows.every(x=>x.owner && x.caseNumber?.startsWith("R") && x.owedCents!>0)).toBe(true);
  expect(new Set(rows.map(r=>r.caseNumber)).size===rows.length).toBe(true);
  expect(principal).toBeDefined();
},90000);
