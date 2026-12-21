// The age range changes each January. The generation is fixed by birth year.
export type OwnerAge = { year: number; domain?: string; recordedAt: string };
export const isBoomer = (year?: number) => year !== undefined && Number.isInteger(year) && year >= 1946 && year <= 1964;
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
  const birth = "(?:born|birth year|year of birth|date of birth|dob)";
  const date =
    "(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: [0-3]?[0-9](?:st|nd|rd|th)?)? (?:of )?|(?:0?[1-9]|1[012]) (?:0?[1-9]|[12][0-9]|3[01]) )?";
  const pattern = new RegExp(
    "\\b" + name + " (?:was )?" + birth + " (?:is )?(?:(?:in|on) )?" + date + "((?:19|20)[0-9]{2})\\b",
    "g",
  );
  return Array.from(line.matchAll(pattern), (m) => Number(m[1]));
}
