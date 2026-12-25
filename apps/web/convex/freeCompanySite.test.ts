import { expect, test } from "vitest";
import { freeCompany } from "./lib/freeCompany";

const page = (url: string, text: string) => ({ url, title: "Contact", text }) as never;
const look = async (website: string | undefined, pages: never[]) => {
  const asked: string[] = [];
  const checked: string[] = [];
  const answer = await freeCompany({
    input: { name: "Bondoc Roofing", company: "Bondoc Roofing", website, mailing: { city: "San Antonio", state: "TX" } },
    needPhone: false, needEmail: true, byField: true, blocked: [],
    search: async (q: string) => (asked.push(q), pages),
    verify: async (address: string) => (checked.push(address), { verdict: "valid" as const, provider: "reoon" as const }),
  } as unknown as Parameters<typeof freeCompany>[0]);
  return { answer, asked, checked };
};

test("a business's own site is searched for its inbox, and nobody else's address is taken from it", async () => {
  const { answer, asked } = await look("bondocroofing.com", [
    page("https://directory.example/bondoc", "office@bondocroofing.com"),
    page("https://www.bondocroofing.com/contact", "Site by hello@agency.com. Write to office@bondocroofing.com"),
  ]);
  expect(asked[0]).toBe('site:bondocroofing.com "Bondoc Roofing" contact email');
  expect(answer.email).toMatchObject({ email: "office@bondocroofing.com", verified: true });
});

test("without a site, or with a page on somebody else's, the lookup is as it was", async () => {
  expect((await look(undefined, [])).asked.some((q) => q.startsWith("site:"))).toBe(false);
  expect((await look("facebook.com/bondoc", [])).asked.some((q) => q.startsWith("site:"))).toBe(false);
});
