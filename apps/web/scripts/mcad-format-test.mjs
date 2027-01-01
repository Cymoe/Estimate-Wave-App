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
assert(header.length===57 && header[0]==="yr" && header[1]==="id" && header[2]==="code");
assert(header[22]==="tax" && header[23]==="paid");
if(schema) for(const def of schema.split(/[\n\r]+/)) {
  if (/^\s*(?:\d+\s*)?(?:tax|paid|code|id|yr|is[A-Za-z]+|payplan|latefee|latepaid|owner_interest|pidt)\b/.test(def) && /^[a-z\s0-9\[\]\(\),.\-_$\/:=]+$/.test(def))
    console.log('Schema definition',def.trim().slice(0,95));
}
const ownerChecks = new Map(), held = new Set(), positive = new Set(), age = new Map();
const tally = {}, accountSet = new Set(), chargeSet = new Set();
const add = k=>tally[k]=(tally[k]||0)+1;
for(let pos=raw.indexOf(10)+1; pos<raw.length;) {
  let end=raw.indexOf(10,pos); if(end<0)end=raw.length;
  const line=raw.subarray(pos,end).toString('latin1').trim();pos=end+1;
  if(!line) continue;
  const row=(line.match(/(?:^|,)(?:"(?:[^"]|"")*"|[^",]*)/g)||[]).map(c=>c.replace(/^,/,'').replace(/^"|"$/g,'').trim());
  if(row.length!==57){add('wrongWidth');continue;}
  const [year,id,code]=row;
  if(!/^[A-Z]\d{9}$/.test(id)) {add('wrongId');continue;}
  if(!id.startsWith('R'))continue;
  if (!/^\d{4}$/.test(year))add("invalidYear");else if(+year>2025)add("future");else if(+year<1900)add("pre1900");
  const n=row[5]; const first=ownerChecks.get(id);
  if(first && first.owner!==n)add("differentName");
  if(first && first.key!==row[4])add("differentOwnerID");
  if(first && first.address!==row.slice(42,50).join())add("differentSite");
  if(first && first.owner!==n)held.add(id);
  ownerChecks.set(id,{owner:n,key:row[4],address:row.slice(42,50).join()});
  if(row[16]||[24,25,27,28,29,30,34,37,53,55].some(i=>row[i]!=="False" && row[i]!=="FALSE" && row[i]!=="false"))held.add(id);
  if(Number(row[22]) < Number(row[23]))add('overpaid');
  if(Number(row[22]) > Number(row[23]) && +year>1900 && +year<=2025) {
    positive.add(id);const years=age.get(id)??new Set();years.add(year);age.set(id,years);
  }
  accountSet.add(id); add('rowsR');
  if(chargeSet.has([id,year,code].join()))add('duplicateCharge');
  chargeSet.add([id,year,code].join());
  for(const i of [16,24,25,27,28,29,30,34,37,53,55]) {
    const val = row[i].toUpperCase();
    add(header[i]+'_'+(['Y','N','0','1','F','T','TRUE','FALSE','-1',''].includes(val)?val:'other'));
  }
  for(const i of [22,23,51,52]) {
    const val=row[i]; add(header[i]+'_'+(!val?'blank':Number(val)===0?'zero':Number(val)<0?'negative':/^\d+(?:\.\d{1,2}0*)?$/.test(val)?'dollars':'other'));
  }
  if(!code)add('emptyCode'); if(!year||!/^\d{4}$/.test(year)||Number(year)>2025||Number(year)<1900)add('wrongYear');
  if(!row[5])add('noOwner'); if(!row[42])add('noSite');
}
console.log('test totals',JSON.stringify({accounts:accountSet.size,positive:positive.size,held:held.size,candidate:[...positive].filter(x=>!held.has(x)).length,older:[...positive].filter(x=>!held.has(x)&&age.get(x)?.size>1).length,...tally}));
