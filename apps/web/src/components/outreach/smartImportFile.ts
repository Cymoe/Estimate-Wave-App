import { prepareSmartRow, type SmartRow } from '../../../convex/lib/smartImport';
import { MAX_IMPORT_ROWS } from '../../../convex/lib/prospects';

export type Sheet = { headers: string[]; rows: string[][]; name?: string };
export type Mapping = Record<string, number>;
const MAX_BYTES = 5_000_000;
const MAX_COLUMNS = 200;
const tooLarge = 'Choose a file or paste a list up to 5 MB.';
const rowLimit = 'Split the list into files of up to 5,000 rows.';
const columnLimit = 'Keep up to 200 columns in the list.';
const invalidRow = 'Check the number of columns and quotation marks in this row.';

export const fieldLabels: Record<string, string> = {
  company: 'Company', trade: 'Trade', phone: 'Office phone', email: 'Business email', emailKind: 'Email type',
  person: 'Decision maker', firstName: 'First name', lastName: 'Last name', title: 'Job title',
  research: 'Research', notes: 'Call notes', website: 'Website', city: 'City', address: 'Street address',
  state: 'State', zip: 'ZIP code', market: 'Market', tier: 'Tier', rating: 'Rating', reviews: 'Review count',
  origin: 'List source', sources: 'Source links', personSource: 'Decision maker source', emailSource: 'Email source',
  phoneSource: 'Phone source', linkedin: 'LinkedIn URL',
};

// Match explicit labels before aliases. A bare "Name" can be a business or a person.
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const aliases: Record<string, string[]> = {
  company: ['company', 'companyname', 'business', 'businessname', 'organization', 'organizationname', 'organisation', 'accountname', 'companylegalname', 'firm', 'prospect'],
  trade: ['vertical', 'trade', 'industry', 'sector', 'businesscategory', 'companyindustry', 'category'],
  phone: ['officephone', 'officephonenumber', 'businessphone', 'mainphone', 'companyphone', 'workphone', 'officenumber', 'mainline', 'officeline', 'phoneoffice', 'phone', 'phonenumber', 'telephone', 'phonework', 'businessphonenumber', 'companyphonenumber', 'mainphonenumber', 'organizationphone', 'office'],
  email: ['workemail', 'businessemail', 'email', 'emailaddress', 'workemailaddress', 'publishedemail', 'directworkemail', 'companyemail', 'officeemail', 'decisionmakeremail', 'decisionmakeremailaddress', 'contactemail', 'personemail', 'personemailaddress', 'emailwork', 'emailaddresswork', 'directemail'],
  emailKind: ['emailtype', 'emailkind', 'inboxtype'],
  person: ['decisionmaker', 'decisionmakername', 'decisionmakerfullname', 'primarycontactname', 'primarycontact', 'contactname', 'decisionmakercontactname', 'contactfullname', 'personname', 'personfullname', 'fullname', 'contactperson', 'person', 'ownername', 'owner', 'president', 'founder', 'ceo', 'contact'],
  firstName: ['firstname', 'givenname', 'contactfirstname', 'personfirstname', 'decisionmakerfirstname'],
  lastName: ['lastname', 'surname', 'familyname', 'contactlastname', 'personlastname', 'decisionmakerlastname'],
  title: ['decisionmakertitle', 'decisionmakerjobtitle', 'jobtitle', 'contacttitle', 'contactjobtitle', 'persontitle', 'personjobtitle', 'title', 'position', 'role', 'decisionmakerrole', 'ownerrole', 'ownertitle'],
  research: ['research', 'researchanswer', 'researchnotes', 'companyresearch', 'researchsummary', 'companybackground', 'reasonforfit', 'whyfit', 'fit', 'background', 'summary', 'description', 'companydescription'],
  notes: ['callnotes', 'notes', 'note', 'callscript', 'script', 'openingquestion', 'opener', 'conversationstarter', 'conversationstarters', 'callguide', 'callbrief', 'signals'],
  website: ['website', 'companywebsite', 'businesswebsite', 'websiteurl', 'companydomain', 'domain', 'site', 'url'],
  city: ['city', 'mailingcity', 'companycity', 'addresscity', 'companyaddresscity', 'businesscity'],
  address: ['streetaddress', 'address', 'street', 'mailingaddress', 'addressline1', 'addressstreet', 'companyaddress', 'companyaddressstreet'],
  state: ['state', 'mailingstate', 'companystate', 'addressstate', 'companyaddressstate', 'statecode'],
  zip: ['zip', 'zipcode', 'postalcode', 'mailingzip', 'companyzip', 'addresszip', 'companyaddresszip', 'addresspostalcode'],
  market: ['market', 'region', 'territory'], tier: ['tier', 'prioritytier'],
  rating: ['googlerating', 'rating', 'stars'], reviews: ['googlereviews', 'reviewcount', 'reviews', 'numberofreviews'],
  origin: ['origin', 'listsource', 'sourcename', 'agent', 'researcher', 'provider', 'datasource', 'sourceagent', 'sourceprovider'],
  sources: ['researchsources', 'sources', 'sourceurls', 'sourceurl', 'sourcelinks', 'sourcelink', 'source', 'evidence', 'evidenceurl', 'citations', 'researchsource', 'researchurl'],
  personSource: ['decisionmakersource', 'decisionmakersourceurl', 'personsource', 'personsourceurl', 'namesource', 'ownersource', 'contactsource'],
  emailSource: ['emailsource', 'emailsourceurl'], phoneSource: ['phonesource', 'phonesourceurl'],
  linkedin: ['linkedin', 'linkedinurl', 'personlinkedin', 'contactlinkedin', 'decisionmakerlinkedin', 'companylinkedinurl', 'personlinkedinurl', 'contactlinkedinurl', 'decisionmakerlinkedinurl', 'companylinkedin'],
};

export function guessMapping(headers: string[]): Mapping {
  const keys = headers.map(key);
  const result: Mapping = {};
  for (const [field, labels] of Object.entries(aliases)) {
    const match = labels.find(label => keys.includes(label));
    if (match && keys.indexOf(match) === keys.lastIndexOf(match)) result[field] = keys.indexOf(match);
  }
  if (result.origin === undefined && keys.includes('source') && keys.indexOf('source') === keys.lastIndexOf('source') && result.sources !== keys.indexOf('source')) {
    result.origin = keys.indexOf('source');
  }
  if (result.person !== undefined) {
    delete result.firstName;
    delete result.lastName;
  }
  return result;
}

function sheetOf(matrix: string[][], name?: string): Sheet {
  const [headers, ...rows] = matrix;
  if (!headers?.some(h => h.trim()) || !rows.some(row => row.some(c => c.trim()))) {
    throw new Error('Include a header row and at least one business.');
  }
  if (headers.length > MAX_COLUMNS) throw new Error(columnLimit);
  if (headers.some(h => h.length > 250)) throw new Error('Keep each column label under 250 characters.');
  if (headers.some(h => /\p{Cf}/u.test(h))) throw new Error('Remove hidden characters from column labels.');
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(rowLimit);
  return { headers: headers.map(h => h.trim()), rows, ...(name ? { name } : {}) };
}

// Preserve quoted separators, line breaks and escaped quotes in pasted research.
// Stop before constructing an unbounded grid from a malformed file.
function delimited(text: string): Sheet {
  const firstLine = text.split(/[\r\n]/, 1)[0];
  const sep = firstLine.includes('\t') ? '\t' : firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const matrix: string[][] = [];
  let quoted = false;
  let closed = false;
  let cell = '';
  let row: string[] = [];
  function pushCell() {
    if (row.length >= MAX_COLUMNS) throw new Error(columnLimit);
    row.push(cell);
    cell = '';
    closed = false;
  }
  function pushRow() {
    if (matrix.length > MAX_IMPORT_ROWS) throw new Error(rowLimit);
    pushCell();
    matrix.push(row);
    row = [];
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === sep) pushCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      pushRow();
    } else if (closed && !/\s/.test(c)) throw new Error(invalidRow);
    else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('Close the last quotation mark in the list.');
  if (cell || closed || row.length) pushRow();
  return sheetOf(matrix);
}

const isObject = (item: unknown): item is Record<string, unknown> =>
  !!item && typeof item === 'object' && !Array.isArray(item);

function jsonSheet(text: string): Sheet {
  let input: unknown;
  try { input = JSON.parse(text); }
  catch { throw new Error('Check the JSON or paste a spreadsheet with column headers.'); }
  let attribution = '';
  if (isObject(input)) {
    const groups = Object.entries(input).filter(([field, value]) =>
      /^(leads|prospects|companies|contacts|businesses|data|results|rows|items|records)$/i.test(field) && Array.isArray(value));
    if (groups.length > 1) throw new Error('Choose one list of businesses from the JSON.');
    if (groups.length) {
      const label = input.origin ?? input.agent ?? input.provider;
      if (typeof label === 'string' && label.trim()) attribution = label.trim();
      if (attribution.length > 120) throw new Error('Use a list source of up to 120 characters.');
      input = groups[0][1];
    } else input = [input];
  }
  if (!Array.isArray(input)) throw new Error('Use a JSON list of business records.');
  if (input.length > MAX_IMPORT_ROWS) throw new Error(rowLimit);
  const headers = new Set<string>();
  const rows = input.map(entry => {
    if (!isObject(entry)) throw new Error('Each JSON row must be one business record.');
    const row = new Map<string, string>();
    function visit(item: Record<string, unknown>, prefix = '', depth = 0) {
      if (depth > 5) throw new Error('Simplify the nested JSON or export it as CSV.');
      for (const [field, value] of Object.entries(item)) {
        const label = prefix + field;
        if (label.length > 250) throw new Error('Keep each JSON field label under 250 characters.');
        if (isObject(value)) { visit(value, label + '.', depth + 1); continue; }
        if (row.has(label)) throw new Error('Two JSON fields have the same column name.');
        headers.add(label);
        if (headers.size > MAX_COLUMNS) throw new Error(columnLimit);
        const content = Array.isArray(value)
          ? value.map(v => isObject(v) ? (typeof v.url === 'string' ? v.url : JSON.stringify(v)) : String(v ?? '')).join(' ')
          : String(value ?? '');
        row.set(label, content);
      }
    }
    visit(entry);
    return row;
  });
  if (attribution) {
    const names = Array.from(headers);
    const source = names[guessMapping(names).origin] ?? 'origin';
    headers.add(source);
    for (const row of rows) if (!row.get(source)?.trim()) row.set(source, attribution);
  }
  const labels = Array.from(headers);
  return sheetOf([labels, ...rows.map(row => labels.map(label => row.get(label) ?? ''))]);
}

// Research agents commonly return a table or a fenced data block. Only read
// literal cell text. Never render markup or visit links while parsing.
function markdownCells(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, '').replace(/\\\|/g, '\0').split('|', MAX_COLUMNS + 1)
    .map(s => s.trim().replace(/\0/g, '|').replace(/^\*\*(.*)\*\*$/, '$1').replace(/^\x60(.*)\x60$/, '$1'));
}

export function parsePasted(text: string): Sheet {
  if (text.length > MAX_BYTES || new Blob([text]).size > MAX_BYTES) throw new Error(tooLarge);
  if (text.includes('\0')) throw new Error('Use plain text or export the list as UTF-8 CSV.');
  const block = text.trim().match(/^\x60{3}(?:json|csv|tsv|md|markdown|text)?[ \t]*\r?\n([\s\S]*)\r?\n\x60{3}$/i);
  const data = block?.[1] ?? text.replace(/^\uFEFF/, '').replace(/^(?:[ \t]*\r?\n)+/, '');
  const [top, separator] = data.split(/\r?\n/, 2);
  if (top.includes('|') && separator?.includes('|') && markdownCells(separator).every(s => /^:?-{3,}:?$/.test(s))) {
    const lines = data.trim().split(/\r?\n/, MAX_IMPORT_ROWS + 3);
    if (lines.length > MAX_IMPORT_ROWS + 2) throw new Error(rowLimit);
    return sheetOf([markdownCells(top), ...lines.slice(2).map(markdownCells)]);
  }
  const first = data.trimStart()[0];
  return first === '[' || first === '{' ? jsonSheet(data) : delimited(data);
}

// Check the archive's declared expansion before passing it to the workbook reader.
// Only plain .xlsx is supported. The reader has no reason to load other formats.
function checkWorkbook(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  const error = () => new Error('Choose an unlocked .xlsx workbook or export the sheet as CSV.');
  if (bytes.byteLength < 22 || view.getUint32(0, true) !== 0x04034b50) throw error();
  let end = view.byteLength - 22;
  while (end > 0 && end >= view.byteLength - 65_557 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end <= 0 || end < view.byteLength - 65_557) throw error();
  let offset = view.getUint32(end + 16, true);
  let expanded = 0;
  const parts = view.getUint16(end + 10, true);
  if (parts > 500) throw error();
  for (let i = 0; i < parts; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50 || (view.getUint16(offset + 8, true) & 1)) throw error();
    expanded += view.getUint32(offset + 24, true);
    if (expanded > 30_000_000) throw new Error('Split the workbook into smaller files or export one sheet as CSV.');
    offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
}

export async function readSheets(file: File): Promise<Sheet[]> {
  if (file.size > MAX_BYTES) throw new Error(tooLarge);
  if (!/\.xlsx$/i.test(file.name)) {
    if (!/\.(csv|tsv|txt|json)$/i.test(file.name)) throw new Error('Choose a CSV, TSV, TXT, JSON or .xlsx file.');
    return [parsePasted(await file.text())];
  }
  const bytes = await file.arrayBuffer();
  checkWorkbook(bytes);
  const xlsx = await import('xlsx');
  const book = xlsx.read(bytes, { type: 'array', cellHTML: false, sheetRows: MAX_IMPORT_ROWS + 2, cellStyles: true });
  const sheets: Sheet[] = [];
  let remaining = MAX_IMPORT_ROWS;
  for (const [i, name] of book.SheetNames.entries()) {
    const tab = book.Sheets[name];
    const ref = tab?.['!fullref'] ?? tab?.['!ref'];
    if (!ref) continue;
    const range = xlsx.utils.decode_range(ref);
    if (range.e.c >= MAX_COLUMNS) throw new Error(columnLimit);
    if (range.e.r > remaining) throw new Error(rowLimit);
    if (book.Workbook?.Sheets?.[i]?.Hidden || tab['!cols']?.some(c => c?.hidden) || tab['!rows']?.some(r => r?.hidden)) {
      throw new Error('This workbook contains hidden data. Export the visible list as CSV before importing.');
    }
    // No formula evaluation or link resolution. Do not substitute stale cached values.
    if (Object.values(tab).some(cell => cell?.f)) throw new Error('Paste values instead of formulas or export the sheet as CSV.');
    const matrix = xlsx.utils.sheet_to_json<string[]>(tab, { header: 1, raw: false, defval: '', blankrows: true });
    if (matrix.length < 2) continue;
    remaining -= matrix.length - 1;
    sheets.push(sheetOf(matrix, name));
  }
  if (!sheets.length) throw new Error('Choose a worksheet with headers and at least one business.');
  return sheets;
}

// Read the original suppression columns independently of the user's field choices.
function restricted(label: string, cell: string) {
  if (!cell) return false;
  const v = key(cell);
  if (/(?:dnc|donotcall|donotcontact|donotemail|dnclist|litigator|optedout|optout|unsubscribed?|suppressed|blocked|wrongnumber|notinterested|declined)(?:flag|status)?$/.test(label)) {
    return !/^(no|n|false|0|clear|notlisted)$/.test(v);
  }
  if (/^(?:cancontact|contactallowed|cancall|canemail|allowcalls|allowemail|optedin)$/.test(label)) return /^(no|n|false|0)$/.test(v);
  return /(?:status|disposition|outcome|restriction)$/.test(label) &&
    /(?:dnc|donotcall|donotcontact|donotemail|notinterested|declined|unsubscribe|optedout|optout|blocked|wrongnumber|suppressed|litigator|bounced|invalid|disconnected)/.test(v);
}

const plainFields = ['phone', 'email', 'title', 'research', 'notes', 'website', 'city', 'address', 'state', 'zip', 'market', 'tier'] as const;
const sourceFields = ['sources', 'personSource', 'emailSource', 'phoneSource', 'linkedin'];

export function mapSheet(sheet: Sheet, mapping: Mapping, origin: string, defaultTrade: string) {
  const headers = sheet.headers.map(key);
  const selected = Object.values(mapping).filter(i => i >= 0);
  const overlap = new Set(selected).size !== selected.length;
  return sheet.rows.flatMap((cells, i) => {
    if (!cells.some(c => c.trim())) return [];
    const get = (k: string) => cells[mapping[k]]?.trim() ?? '';
    const issues: string[] = [];
    if (overlap) issues.push('Choose each source column once.');
    if (cells.length !== headers.length) issues.push(invalidRow);
    if (headers.some((h, j) => restricted(h, cells[j]?.trim()))) {
      issues.push('This record is marked restricted, declined or opted out in the original list.');
    }
    const links: string[] = [];
    const linkedText = (field: string) => {
      const raw = get(field);
      const link = raw.match(/^\[([^\]]+)\]\((https?:\/\/[^\s]+)\)$/i);
      if (!link) return raw;
      if (field === 'website') return link[2];
      links.push(link[2]);
      return link[1];
    };
    const candidate: SmartRow = { company: linkedText('company'), trade: get('trade') || defaultTrade };
    for (const field of plainFields) {
      const value = field === 'website' ? linkedText(field) : get(field);
      if (value) candidate[field] = value;
    }
    const split = [get('firstName'), get('lastName')].filter(Boolean).join(' ');
    const person = linkedText('person') || split;
    if (person) candidate.person = person;
    if (split && person.toLowerCase() !== split.toLowerCase()) {
      issues.push('Choose a single name or the matching first and last names.');
    }
    const kind = key(get('emailKind'));
    if (kind) {
      if (/^(?:direct|directemail|workdirect|individual|directworkemail)$/.test(kind)) candidate.emailKind = 'direct';
      else if (/^(?:company|companyinbox|shared|sharedinbox|general|office|generic)$/.test(kind)) candidate.emailKind = 'company';
      else issues.push('Use direct or company for the email type.');
    }
    if (get('rating')) candidate.rating = Number(get('rating'));
    if (get('reviews')) {
      const v = get('reviews');
      candidate.reviews = /^\d{1,3}(,\d{3})+$/.test(v) ? Number(v.replace(/,/g, '')) : Number(v);
    }
    let attribution = get('origin');
    for (const field of sourceFields) {
      const value = get(field);
      if (!value) continue;
      if (field === 'sources' && headers[mapping[field]] === 'source' && !/[.:/]/.test(value)) {
        attribution = [attribution, value].filter(Boolean).join(' · ');
      } else {
        const urls = value.replace(/\[[^\]\n]{1,200}\]\((https?:\/\/[^\s)]+)\)/gi, '$1')
          .replace(/<(https?:\/\/[^\s>]+)>/gi, '$1');
        links.push(...urls.split(/(?:[;,|]\s*(?=https?:\/\/)|\s+)/i).filter(Boolean));
      }
    }
    if (links.length) candidate.sources = links;
    if (attribution || origin.trim()) candidate.origin = attribution || origin.trim();
    const prepared = prepareSmartRow(candidate);
    return [{ line: i + 2, row: prepared.row, issues: [...issues, ...prepared.issues] }];
  });
}
