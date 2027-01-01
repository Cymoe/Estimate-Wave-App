// Manual branch integration check of the district's published schema. Never log row values or persist files.
import { zipEntries } from '../convex/lib/zip.ts';
import { inflateRawSync } from 'node:zlib';
import assert from 'node:assert/strict';
const url = 'https://midcad.org/wp-content/uploads/2026/03/2025-AND-PRIOR-DELQ-ATTORNEY-FILE.zip';
const res = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(60000) });
assert(res.ok);
const zip = new Uint8Array(await res.arrayBuffer());
assert(zip.length < 20 * 1024 * 1024);
const entries = zipEntries(zip);
const tables=entries.filter(e => /\.csv$/i.test(e.name));
assert(tables.length === 1);
const file=tables[0];
assert(file.size<192*1024*1024);
const raw=file.method===0?Buffer.from(file.data):inflateRawSync(file.data,{maxOutputLength:file.size});
assert(raw.length===file.size);
const fields = raw.subarray(0,8192).toString('latin1').split(/[\n\r]/,1)[0].replace(/^\xef\xbb\xbf/,'');
const sep = ['|',',','\t'].sort((a,b)=>fields.split(b).length-fields.split(a).length)[0];
const header=fields.split(sep).map(c=>c.replaceAll('"','').trim().toLowerCase());
const matrix=entries.find(e=>/\.txt$/i.test(e.name) && e.size===4136);
console.log({size:file.size,date:file.date,columns:header.length,sep,rows:raw.reduce((t,b)=>t+(b===10?1:0),0),layout:Boolean(matrix)});
const schema = matrix && Buffer.from(matrix.method===0?matrix.data:inflateRawSync(matrix.data,{maxOutputLength:4136})).toString('latin1').toLowerCase();
if (schema) {
  // Only report field identifiers documented in the accompanying data dictionary.
  const supported=header.map(s=>/^[a-z_][a-z0-9_]{0,48}$/.test(s) && schema.includes(s) ? s : '?');
  console.log('Dictionary matches',supported.join('|'));
}
assert(header.some(c=>/^(\w+_)?(id|account|acct|prop_id|account_number)$/.test(c)), 'Missing account column');
assert(header.some(c=>/^(\w+_)?(balance|amount_due|total_due|tax_due)$/.test(c)), 'Missing explicit balance column');
