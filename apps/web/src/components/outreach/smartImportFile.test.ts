import * as xlsx from 'xlsx';
import { outreachCsv } from './outreachCsv';
import type { OutreachContact } from '../../lib/api';
import { guessMapping, mapSheet, parsePasted, readSheets } from './smartImportFile';

const mapped = (text: string, origin = '', trade = '') => {
  const sheet = parsePasted(text);
  return mapSheet(sheet, guessMapping(sheet.headers), origin, trade);
};

test('pasted spreadsheets keep quoted text, embedded line breaks and links with their offices', () => {
  const text = '\uFEFFBusiness Name\tMain Line\tIndustry\tOwner\tJob Title\tWork Email\tResearch\tCall Notes\tResearch Sources\r\n' +
    'Example Air\t(432) 555-0101\tCommercial HVAC\tJordan Example\tPresident\tTeam@air.example\t"Offers ""Gold"" plans,\nrepairs and replacements"\tAsk about renewals\thttps://air.example/team https://air.example/plans\r\n';
  expect(parsePasted(text).rows[0][6]).toBe('Offers "Gold" plans,\nrepairs and replacements');
  const [item] = mapped(text, 'Muse', 'fallback');
  expect(item.issues).toEqual([]);
  expect(item.line).toBe(2);
  expect(item.row).toMatchObject({
    company: 'Example Air', trade: 'commercial hvac', phone: '4325550101', person: 'Jordan Example',
    title: 'President', email: 'team@air.example', notes: 'Ask about renewals', origin: 'Muse',
    sources: ['https://air.example/team', 'https://air.example/plans'],
  });
  expect(item.row.research).toContain('Offers "Gold" plans,');
});

test('JSON agent data maps nested evidence, inbox type, decision maker, and split names', () => {
  const data = { results: [
    { company: { name: 'Example One', website: 'one.example' },
      decisionMaker: { name: 'Riley Example', title: 'Director', source: 'https://one.example/people' },
      email: { address: 'Office@one.example', kind: 'company', source: 'https://one.example/contact' },
      research: { answer: 'Three branches', sources: [{ title: 'Branches', url: 'https://one.example/stores' }] }, agent: 'Muse' },
    { company: { name: 'Example Two', website: 'two.example' }, email: { address: 'office@two.example' } },
  ] };
  const [first, second] = mapped(JSON.stringify(data), 'Directory', 'Roofing');
  expect(first.issues).toEqual([]);
  expect(first.row).toEqual({
    company: 'Example One', trade: 'roofing', website: 'https://one.example', person: 'Riley Example',
    title: 'Director', email: 'office@one.example', emailKind: 'company', research: 'Three branches',
    sources: ['https://one.example/stores', 'https://one.example/people', 'https://one.example/contact'], origin: 'Muse',
  });
  expect(second.row).toEqual({ company: 'Example Two', website: 'https://two.example', trade: 'roofing', email: 'office@two.example', origin: 'Directory' });
  expect(mapped('[{"business":"Test","first_name":"Taylor","lastName":"Example","website":"test.example"}]')[0].row.person).toEqual('Taylor Example');
  expect(mapped('{"agent":"Muse","leads":[{"company":"Example","phone":"4325550101"}]}')[0].row.origin).toBe('Muse');
});

test('a research agent can paste a Markdown table with source links or a fenced JSON response', () => {
  const table = [
    '| **Company** | Office Phone | Owner | Research | Source | Sources |',
    '| :--- | ---: | --- | --- | --- | --- |',
    '| Example Air | 4325550199 | [Riley Example](https://air.example/owner) | Plans \\| service | Muse | [Plans](https://air.example/plans) |',
  ].join('\n');
  const [record] = mapped(table);
  expect(record.issues).toEqual([]);
  expect(record.row).toMatchObject({ origin: 'Muse', person: 'Riley Example', research: 'Plans | service',
    sources: ['https://air.example/owner', 'https://air.example/plans'] });
  const fence = '\x60\x60\x60';
  expect(mapped([fence + 'json', '[{"company":"Example","phone":"4325550199"}]', fence].join('\n'))[0].row.phone).toBe('4325550199');
  expect(mapped([fence + 'csv', 'Company,Phone', 'Example,4325550199', fence].join('\n'))[0].row.company).toBe('Example');
});

test('an actual Outreach export maps person, title, research, note, phone, mail and address without guessing a trade', () => {
  const csv = outreachCsv([{
    company: 'Example Air', name: 'Example Air', person: { name: 'Alex Example', title: 'Service Director', source: 'csv' },
    phones: [{ number: '4325550101', line: 'work', type: 'landline', source: 'csv' }],
    emails: [{ email: 'service@air.example', source: 'csv' }],
    mailing: { city: 'Midland', state: 'TX', zip: '79701' }, status: 'new', properties: 0, totalValueCents: 0, kinds: ['custom'],
    note: 'Ask about renewals', research: { question: 'Fit', answer: 'Plans, renewals', at: '2026-06-05', sources: [{ title: 'Site', url: 'https://air.example/plans' }] },
    signals: [],
  } as unknown as OutreachContact]);
  const [item] = mapped(csv);
  expect(item.issues).toEqual([]);
  expect(item.row).toEqual({
    company: 'Example Air', person: 'Alex Example', title: 'Service Director', phone: '4325550101',
    email: 'service@air.example', city: 'Midland', state: 'TX', zip: '79701', trade: 'other',
    notes: 'Ask about renewals', research: 'Plans, renewals', sources: ['https://air.example/plans'],
  });
});

test('ambiguous labels need an explicit mapping, and role text or call notes cannot create a person', () => {
  const sheet = parsePasted('Name,Phone,Owner,Notes\nExample,4325550101,Sales Manager,"Ask for Alex Example, owner."');
  expect(guessMapping(sheet.headers).company).toBeUndefined();
  expect(guessMapping(['Company', 'Email', 'Email']).email).toBeUndefined();
  const [checked] = mapSheet(sheet, { ...guessMapping(sheet.headers), company: 0 }, '', '');
  expect(checked.issues.length).toBeGreaterThan(0);
  const [fixed] = mapSheet(sheet, { company: 0, phone: 1, notes: 3 }, '', '');
  expect(fixed.issues).toEqual([]);
  expect(fixed.row.person).toBeUndefined();
  expect(fixed.row.notes).toBe('Ask for Alex Example, owner.');
  expect(mapSheet(sheet, { company: 0, phone: 1, person: 1 }, '', '')[0].issues).toContain('Choose each source column once.');
});

test.each([['DNC', 'yes'], ['Do Not Contact', 'true'], ['Litigator', '1'], ['Status', 'Not interested'],
  ['Email Status', 'Unsubscribed'], ['Outcome', 'wrong_number'], ['Opted out', 'Y']])(
  '%s stays blocked even if ignored in the mapping', (header, value) => {
    const sheet = parsePasted(`Company,Phone,${header}\nPeak,4325550101,${value}`);
    expect(mapSheet(sheet, { company: 0, phone: 1 }, '', '')[0].issues.join()).toMatch(/restricted/);
  },
);

test('bad inputs are reported without silently trimming or discarding data', async () => {
  expect(() => parsePasted('Company,Phone\n"Broken quote,4325550101')).toThrow(/quotation/);
  expect(() => parsePasted('Company,Phone\n' + 'Peak,4325550101\n'.repeat(5001))).toThrow(/5,000/);
  expect(() => parsePasted('[{"company":')).toThrow(/JSON/);
  expect(() => parsePasted('Company,Phone\n')).toThrow(/header/);
  expect(() => parsePasted('Company,Pho\u200bne\nPeak,4325550101')).toThrow(/hidden/);
  expect(() => parsePasted('[]')).toThrow(/header/);
  expect(mapped('Company;Main phone;Call notes\nPeak;4325550101;' + 'x'.repeat(501))[0].issues.join()).toMatch(/500/);
  expect(mapped('Company,Main phone\nPeak,4325550101,extra')[0].issues.join()).toMatch(/number of columns/);
  expect(mapped('Company,Main phone,Source\nPeak,4325550101,javascript:alert(1)')[0].issues.join()).toMatch(/links/);
  expect(mapped('Company,Main phone,Owner\nPeak,4325550101,=1+1')[0].issues.length).toBeGreaterThan(0);
  await expect(readSheets({ size: 5_000_001, name: 'large.csv' } as File)).rejects.toThrow(/5 MB/);
  await expect(readSheets({ size: 0, name: 'unknown.pdf' } as File)).rejects.toThrow(/CSV/);
});

function workbook(mode?: 'formula' | 'hidden'): File {
  const book = xlsx.utils.book_new();
  for (const name of ['West', 'East']) {
    const sheet = xlsx.utils.aoa_to_sheet([['Company', 'Business phone'], [name + ' Example', 4325550101]]);
    if (mode === 'formula') sheet.A2.f = '1+1';
    if (mode === 'hidden') sheet['!rows'] = [{}, { hidden: true }];
    xlsx.utils.book_append_sheet(book, sheet, name);
  }
  const data = xlsx.write(book, { type: 'array', bookType: 'xlsx' });
  return { name: 'muse.xlsx', size: data.byteLength, arrayBuffer: async () => data } as File;
}

test('Excel workbooks offer their named sheets and reject formulas and hidden values', async () => {
  const sheets = await readSheets(workbook());
  expect(sheets.map(s => s.name)).toEqual(['West', 'East']);
  const [east] = mapSheet(sheets[1], guessMapping(sheets[1].headers), '', 'Maintenance');
  expect(east.row).toEqual({ company: 'East Example', phone: '4325550101', trade: 'maintenance' });
  await expect(readSheets(workbook('formula'))).rejects.toThrow(/formulas/);
  await expect(readSheets(workbook('hidden'))).rejects.toThrow(/hidden/);
});
