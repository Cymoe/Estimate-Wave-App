import { deflateRawSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { attorneyLink, readAttorneyArchive, readAttorneyZip } from "./lib/mcadAttorney";
import { bytes, zip } from "./zip.fixture";

const archive = (text: string) => zip({ "DELQ ATTORNEY.txt": bytes(text), "DELQ ATTORNEY_matrix.txt": bytes("field descriptions") }, "2026-03-13");
const csv = "Account,Owner,Property Address,Tax Years,Total Due";
const account = "R000000001,SAMPLE,45 EAST AV,2025,72.33";
const link = (year: number, url = `/wp-content/uploads/${year}.zip`) =>
  `<a class="file" href="${url}"><strong>${year} and Prior Years Delinquent Attorney File</strong></a>`;

describe("MCAD Open Records", () => {
  test("uses the newest cumulative posting and ignores certified and single-quarter files", () => {
    const url = "https://midcad.org/wp-content/uploads/2026/03/2025-AND-PRIOR-DELQ-ATTORNEY-FILE.zip";
    const page = `<a href="/roll.zip">2026 Certified Tax Roll</a>${link(2025, url)}${link(2024)}
      <a href="/quarter.zip">2026 1ST Quarter Delinquent Attorney File</a>`;
    expect(attorneyLink(page)).toEqual({ year: 2025, url });
    expect(attorneyLink(link(2023, "/broken.zip") + page)).toEqual({ year: 2025, url });
    expect(attorneyLink(link(2023) + link(2026) + link(2026))).toEqual({ year: 2026, url: "https://midcad.org/wp-content/uploads/2026.zip" });
  });

  test.each(["http://midcad.org/wp-content/uploads/a.zip", "https://user@midcad.org/wp-content/uploads/a.zip",
    "https://midcad.org.example/wp-content/uploads/a.zip", "//elsewhere.example/roll.zip", "/other.zip", "/wp-content/uploads/a.xlsx"])(
    "does not fall back to an older file if the latest link is unsafe or unsupported (%s)", (url) => {
      expect(() => attorneyLink(link(2024) + link(2025, url))).toThrow(/MCAD/);
    });

  test("requires a single candidate", () => {
    expect(() => attorneyLink("No files")).toThrow(/No cumulative/);
    expect(() => attorneyLink(link(2025) + link(2025, "/wp-content/uploads/other.zip"))).toThrow(/more than one/);
  });
});

describe("MCAD attorney ZIP", () => {
  test("one row per real account, distinct unpaid years and units, explicit snapshot separate from file timestamp", () => {
    const rows = [
      "delq_id|delq_name|delq_strnum|delq_strdir|delq_street|delq_yr|delq_entity|delq_balance|delq_confidential|delq_asofdate|delq_addr1",
      "R000000009|SAMPLE OWNER|20|W|TEST ST|2024|CITY|91.04|N|3/1/2026|MAIL ONLY",
      "R000000009|SAMPLE OWNER|20|W|TEST ST|2024|CITY|91.04|N|3/1/2026|MAIL ONLY",
      "R000000009|SAMPLE OWNER|20|W|TEST ST|2024|SCHOOL|91.04|N|3/1/2026|MAIL ONLY",
      "R000000009|SAMPLE OWNER|20|W|TEST ST|2023|SCHOOL|0.00|N|3/1/2026|MAIL ONLY",
      "R000000009|SAMPLE OWNER|20|W|TEST ST|2025|CITY|120.16|N|3/1/2026|MAIL ONLY",
      "I000000005|INDUSTRIAL||||2024|CITY|90.99|N|3/1/2026|",
      "N000000002|MINERAL||||2024|CITY|90.99|N|3/1/2026|",
      "R000000010|PRIVATE||||2024|CITY|2.22|N|3/1/2026|",
      "R000000010|PRIVATE||||2025|CITY|2.22|Y|3/1/2026|",
      "R000000011|PAID||||2025|CITY|0|N|3/1/2026|",
    ];
    const result = readAttorneyZip(archive(rows.join("\r\n")), 2025);
    expect(result).toEqual({
      snapshotDate: "2026-03-01", fileDate: "2026-03-13", bankrupt: [], owing: { R000000009: [30224, 2], R000000010: [0, 0] },
      file: { read: 10, paid: 1, empty: 0, foreclosures: 0, rows: [
        { line: 2, caseNumber: "R000000009", owner: "SAMPLE OWNER", address: "20 W TEST ST", owedCents: 30224,
          yearsOwed: 2, detail: "MCAD tax years 2024, 2025", date: "2026-03-01" },
      ] },
    });
  });

  test("reads deflated CSV with embedded commas, using file date only as a fallback", () => {
    const data = bytes(csv + '\nR000000001,"SAMPLE, OWNER",101 DEMO PL,"2023, 2025","$3,415.06"');
    const file = zip({ "accounts.csv": deflateRawSync(data) }, "2026-03-14");
    const view = new DataView(file.buffer);
    const central = view.getUint32(file.length - 6, true);
    view.setUint16(8, 8, true);
    view.setUint16(central + 10, 8, true);
    view.setUint32(22, data.length, true);
    view.setUint32(central + 24, data.length, true);
    expect(readAttorneyZip(file, 2025)).toMatchObject({
      fileDate: "2026-03-14", snapshotDate: undefined,
      file: { rows: [{ owner: "SAMPLE, OWNER", owedCents: 341506, yearsOwed: 2, date: "2026-03-14" }] },
    });
  });

  test("reads TSV or a single Excel sheet without guessing a date", () => {
    const tsv = zip({ "data.tsv": bytes([csv, account].join("\n").replaceAll(",", "\t")) });
    const asRow = (row: string) => "<row>" + row.split(",").map((v) => `<c t="inlineStr"><is><t>${v}</t></is></c>`).join("") + "</row>";
    const workbook = zip({ "xl/workbook.xml": bytes("<workbook/>"), "xl/worksheets/sheet1.xml": bytes(`<worksheet>${asRow(csv)}${asRow(account)}</worksheet>`) });
    const a = readAttorneyZip(tsv, 2025);
    expect(a.file.rows[0].date).toBeUndefined();
    expect(a.file.rows[0].owedCents).toBe(7233);
    expect(readAttorneyZip(zip({ "list.xlsx": workbook }), 2025)).toEqual(a);
  });

  test.each([
    ["unknown columns", "Account,Mailing Address,Tax Year,Amount Due\nR000000001,1 MAIN,2025,500"],
    ["newer year", csv + "\n" + account.replace("2025", "2026")],
    ["no balance", csv + "\n" + account.replace("72.33", "")],
    ["malformed amount", csv + "\n" + account.replace("72.33", '"7,2.33"')],
    ["conflicting amounts", [csv, account, account.replace("72.33", "5")].join("\n")],
    ["overlap", [csv, account.replace("2025", "2024-2025"), account].join("\n")],
    ["ambiguous columns", [csv + ",Total Owed", account + ",81.98"].join("\n")],
    ["unit subtotal", [csv + ",Entity", account + ",TOTAL"].join("\n")],
    ["mixed dates", [csv + ",As of", account + ",3/1/2026", account + ",4/1/2026"].join("\n")],
    ["no usable rows", csv + "\n" + account.replace("SAMPLE", "CONFIDENTIAL")],
    ["bad account", csv + "\n" + account.replace("R000000001", "R123")],
    ["truncated", csv + "\n" + account + "\nR000000002,SAMPLE"],
  ])("stops on %s without putting private fields in the error", (_, text) => {
    expect(() => readAttorneyZip(archive(text), 2025)).toThrow(/^(?!.*SAMPLE).*(MCAD|account)/);
  });

  test("rejects invalid, oversized or ambiguous archives", () => {
    expect(() => readAttorneyZip(bytes("not a ZIP"), 2025)).toThrow(/table/);
    expect(() => readAttorneyZip(zip({ "one.csv": bytes(csv), "two.txt": bytes(csv) }), 2025)).toThrow(/one data table/);
    const large = archive(csv);
    const view = new DataView(large.buffer);
    view.setUint32(view.getUint32(large.length - 6, true) + 24, 0x7fffffff, true);
    expect(() => readAttorneyZip(large, 2025)).toThrow(/large/);
  });
});

// Sized like an actual MCAD delivery: one compressed text table and its layout.
function compressedTable(raw: string, declaredSize?: number, name = "list.csv") {
  const data = bytes(raw);
  const size = declaredSize ?? data.length;
  const file = zip({ [name]: deflateRawSync(data), "layout.txt": bytes("Description of fields") }, "2026-03-03");
  const view = new DataView(file.buffer);
  const central = view.getUint32(file.length - 6, true);
  view.setUint16(8, 8, true);
  view.setUint16(central + 10, 8, true);
  view.setUint32(22, size, true);
  view.setUint32(central + 24, size, true);
  return file;
}

describe("streaming MCAD tables", () => {
  test("large deflated CSV keeps the last real row and deduplicates across chunks", async () => {
    const filler = "N000000004,MINERAL," + "X".repeat(116) + ",2024,1.99\r\n";
    const archive = compressedTable(csv + "\r\n" + account + "\r\n" + filler.repeat(151_000) + account + "\r\n" + account.replace("2025", "2024"));
    expect(() => readAttorneyZip(archive, 2025)).toThrow(/too large/);
    const { file, fileDate } = await readAttorneyArchive(archive, 2025);
    expect(fileDate).toBe("2026-03-03");
    expect(file.read).toBe(151_003);
    expect(file.rows).toEqual([expect.objectContaining({ caseNumber: "R000000001", yearsOwed: 2, owedCents: 14466 })]);
  }, 20_000);

  test("stops before returning partial results on excess, cut-off or oversized data", async () => {
    const prefix = csv + "\n" + account + "\n";
    await expect(readAttorneyArchive(compressedTable(prefix, 193 * 1024 * 1024), 2025)).rejects.toThrow(/too large/);
    await expect(readAttorneyArchive(compressedTable(prefix, 95_518_846), 2025)).rejects.toThrow(/incomplete/);
    await expect(readAttorneyArchive(compressedTable(prefix + "X".repeat(40_000), 95_518_846), 2025)).rejects.toThrow(/line length/);
    const bad = compressedTable(prefix + (" ".repeat(8000) + "\n").repeat(2700) + account.replace("72.33", "unknown"));
    await expect(readAttorneyArchive(bad, 2025)).rejects.toThrow(/balance/);
  }, 20_000);

  test("the small-file path preserves prior behavior", async () => {
    const small = archive(csv + "\n" + account);
    expect(await readAttorneyArchive(small, 2025)).toEqual(readAttorneyZip(small, 2025));
  });
});

test("the 57-column district format uses base tax less payments per year and unit and flags special cases", () => {
  const names = "yr id code geoid ownerid owner_name owner_incareof owner_line1 owner_line2 owner_line3 owner_city owner_state owner_zip owner_interest legal stmtnum payplan examt txbl morate israte rate tax paid isnsf iswarrant warrantdt isinstall isquarter issplit isbankrupt bankruptnum bankruptdtstart bankruptdtend isdefer defdtstart defdtend issuit suitnum suitfiledt suitjdgdt returnmailcd situsstreet situsdir situsnum situssfx situssfx2 situsunitind situsunitnum situszip latecd latefee latepaid ispersonal pidt isinterestonly contractdt".split(" ");
  const row = (id: number, extra: Record<string,string>={}) => {
    const values: Record<string,string> = { yr:"2025",id:"R"+String(id).padStart(9,"0"),code:"CITY", owner_name:"TEST OWNER",ownerid:"1",
      tax:"70.55",paid:"30.05",situsstreet:"TEST",situsnum:"8",latefee:"90.75",...extra };
    return names.map(n => values[n] ?? (n.startsWith("is") ? "False" : "")).join(",");
  };
  const check = (...rows:string[]) => readAttorneyZip(archive([names.join(","),...rows].join("\n")),2025);
  const r=check(row(1),row(1),row(1,{code:"COUNTY"}),row(1,{yr:"2024"}),row(1,{yr:"2026"}),row(2),row(2,{yr:"2023",isdefer:"True"}),
    row(3,{payplan:"P"}),row(4,{paid:"-2.25"}),row(5,{paid:"70.55"}),row(6,{isbankrupt:"True"}),row(7),row(7,{ownerid:"2",yr:"2024"}));
  expect(r.principal).toEqual({held:5,outside:1});
  // Held back or not, whoever owes is there; only the account paid in full isn't. An unclear amount is no amount.
  expect(Object.keys(r.owing).sort()).toEqual([1,2,3,4,6,7].map(n=>"R00000000"+n));
  expect(r.owing.R000000001).toEqual([12150,2]);
  expect(r.owing.R000000004).toEqual([0,0]);
  expect(r.bankrupt).toEqual(["R000000006"]);
  expect(r.file.rows).toHaveLength(1);
  expect(r.file.rows[0]).toMatchObject({caseNumber:"R000000001",owedCents:12150,yearsOwed:2,address:"8 TEST"});
  expect(r.file.paid).toBe(1);
  expect(()=>check(row(1,{paid:"unknown"}))).toThrow(/payment/);
});
