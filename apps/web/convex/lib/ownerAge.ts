// The age range changes each January. The generation is fixed by birth year.
export type OwnerAge = { year: number; domain?: string; recordedAt: string };
export const isBoomer = (year?: number) =>
  year !== undefined && Number.isInteger(year) && year >= 1946 && year <= 1964;
export const validBirthYear = (year: number, now = new Date().getUTCFullYear()) =>
  Number.isInteger(year) && year >= now - 115 && year <= now - 18;
export function ageRange(year: number, now = new Date().getUTCFullYear()) {
  return String(now - year - 1) + "–" + String(now - year);
}

// Only a statement attached to the matched name counts. Never infer a birth
// year from an undated age, transaction date, address, or property age.
export function birthEvidence(line: string, first: string, last: string) {
  // Input is already normalized and stripped of URLs and email addresses.
  if (![first, last].every((word) => /^[a-z ]{2,45}$/.test(word))) return [];
  const name = "(?:" + first + " (?:[a-z] )?" + last + "|" + last + " " + first + ")";
  const birth = "(?:born|birth year|year of birth|date of birth|dob|birthdate|birthday)";
  const date =
    "(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: [0-3]?[0-9](?:st|nd|rd|th)?)? (?:of )?|(?:0?[1-9]|1[012]) (?:0?[1-9]|[12][0-9]|3[01]) )?";
  const pattern = new RegExp(
    "\\b" +
      name +
      " (?:was |is |s |age[d]? [0-9]{2,3} )?" +
      birth +
      " (?:is )?(?:(?:in|on) )?" +
      date +
      "((?:19|20)[0-9]{2})\\b",
    "g",
  );
  return Array.from(line.matchAll(pattern), (m) => Number(m[1]));
}

// A reported age can span two birth years. Never turn the midpoint into an exact year.
export type AgeBand = { min: number; max: number; asOf: number; source: string };
export type AgeHints = { band?: AgeBand; seniorRoll?: string; conflict?: boolean };
export function validBand(b: AgeBand, now = new Date().getUTCFullYear()) {
  return (
    [b.min, b.max, b.asOf].every(Number.isInteger) &&
    b.min >= 18 &&
    b.max <= 115 &&
    b.min <= b.max &&
    b.asOf <= now &&
    b.asOf >= now - 10 &&
    !!b.source &&
    b.source.length <= 253
  );
}
export function years(b: AgeBand) {
  return [b.asOf - b.max - 1, b.asOf - b.min] as const;
}
export function likelyBoomer(h?: AgeHints) {
  if (!h?.band || h.conflict || !validBand(h.band)) return false;
  const [lo, hi] = years(h.band);
  return lo >= 1946 && hi <= 1964;
}
export function combineBands(a: AgeHints, b: AgeBand): AgeHints {
  if (a.conflict || !validBand(b)) return a;
  if (!a.band || !validBand(a.band)) return { ...a, band: b };
  const [lo, hi] = years(a.band),
    [start, end] = years(b);
  if (end < lo || start > hi) return { ...a, band: undefined, conflict: true };
  return end - start < hi - lo ? { ...a, band: b } : a;
}

// Only as-of dates or dated publications. Never assume the year of the search.
export function reportedAges(line: string, first: string, last: string, source: string, publishedDate?: string) {
  if (![first, last].every((w) => /^[a-z ]{2,45}$/.test(w))) return [];
  const who = "(?:" + first + " (?:[a-z] )?" + last + "|" + last + " " + first + ")";
  const pattern = new RegExp(
    "\\b" +
      who +
      " (?:(?:is |was )?(?:age[d]? |age of )?(\\d{2,3})(?: years? old)? (?:as of |in )((?:19|20)\\d{2}))\\b",
    "g",
  );
  const ages = Array.from(line.matchAll(pattern), (m) => ({ min: +m[1], max: +m[1], asOf: +m[2], source }));
  if (
    !ages.length &&
    publishedDate &&
    /^\d{4}-\d\d-\d\d(?:T|$)/.test(publishedDate) &&
    Date.parse(publishedDate) <= Date.now()
  ) {
    const atPublication = new RegExp(
      "\\b" + who + " (?:is )?(?:age[d]? (\\d{2,3})|(\\d{2,3}) years? old)\\b(?! (?:in|as of|when|at|on|during)\\b)",
      "g",
    );
    for (const m of line.matchAll(atPublication)) {
      const age = Number(m[1] ?? m[2]);
      ages.push({ min: age, max: age, asOf: Number(publishedDate.slice(0, 4)), source });
    }
  }
  return ages.filter((b) => validBand(b));
}
