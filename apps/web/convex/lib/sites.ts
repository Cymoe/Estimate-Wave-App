// Company websites (convex/sites/sites.ts): one app serves every company's site, chosen by the domain it is opened
// on. The pattern follows the painting sites the owner pointed to (city + promise headline, rating, trust chips, a
// two-step estimate form, before-and-afters, FAQs written for Google and AI answers), in our own design.
//
// Honesty: every claim on a site (rating, warranty, licensed, years) is one the company has confirmed. A site made
// from sample details says so in Ops and is never published until each one is replaced or confirmed.

/** A service a site can show, and the photo tags that count as its work (the ad Library's tags). */
export const SITE_SERVICES = [
  { slug: "cabinet-painting", name: "Cabinet painting", works: ["cabinets-painted"], blurb: "Kitchen and bathroom cabinets sprayed smooth, so you keep the cabinets you have and lose the dated look." },
  { slug: "interior-painting", name: "Interior painting", works: ["interior-walls"], blurb: "Walls, ceilings and trim, with furniture and floors protected and the house left clean every day." },
  { slug: "exterior-painting", name: "Exterior painting", works: ["exterior-repaint", "brick"], notIf: /\b(kitchen|cabinet|vanity|bathroom|bedroom|living room|hallway)/i, blurb: "Siding, trim, doors and brick, prepped properly so the finish holds up to West Texas sun." },
  { slug: "fence-staining", name: "Fence staining", works: ["fence-stain"], blurb: "Fences cleaned, repaired where needed and stained to protect the wood and bring the color back." },
] as const;
export type SiteServiceSlug = (typeof SITE_SERVICES)[number]["slug"];

export interface SiteFaq {
  q: string;
  a: string;
}
export interface SiteReview {
  name: string;
  text: string;
  town?: string;
}

/** Everything a site says, as stored. */
export interface SiteContent {
  name: string;
  phone: string;
  city: string;
  state: string;
  serviceArea: string[];
  eyebrow: string;
  headline: string;
  headlineAccent: string;
  about: string;
  rating?: number;
  reviewCount?: number;
  trust: string[];
  services: string[];
  faqs: SiteFaq[];
  reviews: SiteReview[];
  colors: { primary: string; accent: string };
}

/** GoodFit's sample details, to build and look at the site before the real ones are in. Every one is a placeholder. */
export const GOODFIT_SAMPLE: SiteContent = {
  name: "GoodFit Painting",
  phone: "(432) 555-0100",
  city: "Midland",
  state: "TX",
  serviceArea: ["Midland", "Odessa"],
  eyebrow: "Painting your home should feel easy",
  headline: "Your Midland Painting Company That",
  headlineAccent: "Shows Up and Gets It Right",
  about:
    "GoodFit Painting is a locally owned painting company in Midland and Odessa. We walk your home, give you a clear written quote, and keep the job clean from the first day to the last.",
  rating: 5,
  reviewCount: 24,
  trust: ["Free written quote", "Licensed & insured", "Locally owned", "Clean job sites"],
  services: ["cabinet-painting", "interior-painting", "exterior-painting", "fence-staining"],
  faqs: [
    { q: "How much does cabinet painting cost in Midland?", a: "It depends on how many doors and drawers you have, their condition, and the finish you want. We count them at a free visit and give you a written price before any work starts." },
    { q: "Is painting cabinets cheaper than replacing them?", a: "Usually by a wide margin. You keep the boxes and doors you already own; we clean, sand, prime and spray them, so the kitchen looks new without a remodel." },
    { q: "How long does an interior repaint take?", a: "Most rooms take a day or two. We give you the schedule with your quote, so you know which days we'll be there." },
    { q: "Do I need to move my furniture?", a: "No. We move what needs moving, cover floors and furniture, and put everything back when we're done." },
  ],
  reviews: [
    { name: "Sample review", text: "Placeholder: a real customer's words go here once the owner adds them.", town: "Midland" },
  ],
  colors: { primary: "#1d3557", accent: "#f2b134" },
};

/** "GoodFit Painting" → "goodfit-painting". */
export const slugOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** A domain as stored and matched: lowercase, no scheme, path, port or leading www. */
export const hostOf = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#:].*$/, "")
    .replace(/^www\./, "");

/** What search engines and AI assistants read: the business, its services and its FAQs (schema.org JSON-LD). */
export function structuredData(site: SiteContent, url: string) {
  const business: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "HousePainter",
    name: site.name,
    url,
    telephone: site.phone,
    address: { "@type": "PostalAddress", addressLocality: site.city, addressRegion: site.state, addressCountry: "US" },
    areaServed: site.serviceArea.map((town) => ({ "@type": "City", name: town })),
    makesOffer: site.services
      .map((slug) => SITE_SERVICES.find((s) => s.slug === slug))
      .filter((s): s is (typeof SITE_SERVICES)[number] => Boolean(s))
      .map((s) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: s.name } })),
  };
  if (site.rating && site.reviewCount) business.aggregateRating = { "@type": "AggregateRating", ratingValue: site.rating, reviewCount: site.reviewCount };
  const faq = site.faqs.length
    ? { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: site.faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }
    : null;
  return faq ? [business, faq] : [business];
}

/** What the estimate form sends into Intake, as a lead from the company's own website. */
export const SITE_CONSENT = "Submitted the website estimate form under its notice: the company may call, text or email about this job";
