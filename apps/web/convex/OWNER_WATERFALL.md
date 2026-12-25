# Find phones & emails in Outreach

Select a list, optionally filter it, and choose **Find phones & emails**. Review
the count, the maximum Outreach wallet charge and the provider disclosure before
confirming. Single owners and bulk actions use the same queue. Opening a list,
viewing **Data sources** or deploying code never starts a new contact search.

- The UI groups owners by missing fields. An email-only lookup leaves the phone
  alone. Existing fields, recent misses, active lookups and saved results are
  respected. A shared decision maker can supply a previously checked result.
- For approved lookups, public records and eligible free searches run before
  paid contact tracing. A named officer can be searched directly. Related
  filings, portfolio permits, public pages and Treg help with missing fields.
  For individuals, matching uses the name and address, with the street kept local.
  The separately configured LeadOcean allowance applies only to its company list.
- Paid sources can fill remaining gaps within the original confirmation.
  Provider usage, including limited free records and verification or screening
  credits, is separate from the Outreach wallet. The wallet still charges a
  qualifying phone unlock even when its source was free. A provider may consume
  a credit on an unsuccessful lookup.
- A permit email still awaiting verification leaves the other free searches open.
  A rejected private email is cleared only if the job, owner and candidate still
  match. A pending address cannot block a different LeadOcean result. The regular
  verifier can check an unresolved address after free discovery. Fresh phone
  results require Do Not Call screening. No messages are sent by a lookup.
- Under **Data sources**, staff can preview the count and retry failed phones,
  emails or both. Each owner counts once. Already queued or successful fields
  stay untouched. The same discovery permissions and provider limits apply.
  A staff retry has no Outreach wallet charge. Provider credits may be used.
- Background credit checks and recovery skip owners on paused passes. A retry
  paused while queued restores its failed fields before contacting a source.
  The hourly check still targets newly connected standard vendors only.

### Provider usage

**Find phones & emails** has no separate provider spending cap. The confirmation
shows the most the Outreach wallet can pay, and a lookup the wallet cannot cover
does not start. Provider requests use the credits already bought with each
provider. All pages, field groups, retries, verification and screening share the
same approval. A staff retry requires a new confirmation. Opening a preview does
not create an approval. Standalone **Research with AI** remains a separate
purchase. An approval made with a cap before this change keeps it. The old
$19.80 default is ignored if a page left open still sends it. A provider
with no confirmed price is never called.

Expand **Current lookup** or **Latest lookup** under the selected list to see
the provider estimate, blocked requests, provider units and posted wallet
charges. Each average divides the total provider estimate by the distinct new
verified emails or callable phone numbers. Reused contacts and unscreened,
Do Not Call or litigator-flagged numbers do not increase those counts.

Convex records the maximum cost of each paid attempt before making a request.
A timeout can still cost money, so it stays in the estimate. Most misses are
free, so the provider invoice is usually lower. The separate Outreach wallet still follows its phone unlock terms.
No provider balances are topped up by this feature.

#### Investor lookups

Under **Data sources → How phone and email lookups work**, staff can compare
the live connection flags with the order in `lib/fieldPlan.ts`. The reference
never makes a provider request. A connection alone does not authorize a lookup.

The platform owner's lookups on every other list follow the same order, with
saved replies read first and unclear answers labeled. Heirs, banks, realtors and
imported people keep the ordinary lookup, and so do everyone else's (`fullPlan`
in `lib/ownerSearch.ts`). Of a couple, the first person named is searched. An
answer about a Jr or Sr is labeled unless it names the same one.

For newly approved investor searches with free discovery enabled, check the
filing roster and supported personal addresses. Ignore unrelated entities,
agents and ambiguous names. Recheck matching Tracerfy, EnformionGO, USASkips,
Skipreach and FastAppend receipts
for the current organization, list and contact while the encrypted copies
remain available (14 days). Existing results and public searches come first.
A free search at its limit is skipped and approved paid searches carry on. Keep each field with the officer
who matched. Check opt-outs and deliverability before saving a mailbox.
Never release a new phone before DNC clearance. A company phone unlock may
cost $2 from the separately approved wallet even if a number is blocked.

Try one eligible source at a time and reconsider both missing fields after
each reply. A positive check ends that field. An unverified mailbox stays on
hold, a conflicting identity stays private and missing values remain blank.
Enhanced searches need new approval.

| Source in order | Minimum reservation in millionths of a dollar | Requirement |
|---|---:|---|
| LeadMagic | 19,800 | Work email only, confirmed business site |
| USASkips | 20,000 | Named person and supported street |
| USASkips candidate search | 5,000 | Optional missing-street review only |
| Skipreach | 50,000 | Named person and supported street |
| MillionPhones via Treg | 75,000 | Named officer and company |
| Tracerfy | 100,000 | Name and address |
| FastAppend | 100,000 | Optional bulk terms, name and city require review |
| EnformionGO | 250,000 | Name and corroborated address |
| Skipmatch | 100,000 | Name with a mailing or rental address, platform owner's own lookups only |

The new routes are disabled by default. Enable only after confirming maximum
per-request cost, plan terms, payload and identity fields against the vendor.
Set the rate under the exact source ID in `lib/fieldPlan.ts`. A separate
`OUTREACH_<SOURCE>_ENABLED=true` switch is required for each new route. Use
uppercase and replace hyphens with underscores. The paid USASkips key must
differ from the trial key. MillionPhones requires a Treg token, Skipreach its
own key, and FastAppend a Tracerfy key. Skipreach, USASkips candidate search
and FastAppend additionally require an explicit per-route
`OUTREACH_<SOURCE>_CONTRACT` matching the allowlisted URL, authentication
and response shape in `lib/personalSources.ts`. These are disabled adapter
contracts until confirmed. Do not assume the vendor supports the shape or
set a URL by guessing. There is no automatic batch purchase or refill.

#### Skipmatch, the last source

Set `SKIPMATCH_API_KEY` ([API](https://skipmatch.com/docs/api); scopes
`searches:write`, `orders:read`, `results:read`). Removing it turns the source
off. It is asked last, about one person, and only for a lookup the platform's
owner started. Clients' approvals never include it. A hit costs 10 cents of
prepaid credit, a miss nothing, and every request caps the price at 10 cents.

One search is an order, a wait and a small results file. The order's key is
derived from the request, so an order still open when a lookup ends is read by
the next Find within a day, not bought again. Only "Name match" with an empty
owner name check counts as this person. Anything else is shown to the owner
with a label. Registered agents and attorneys are never searched. Its numbers
carry no Do Not Call flags, so they go through the usual screening.

#### Connect USASkips for investor lookups

1. Keep `OUTREACH_USASKIPS_ENABLED=false` in production Convex settings while
   staging the connection. Generate a dedicated `usk_` key on the
   [API page](https://usaskips.com/developers) and store it as
   `USASKIPS_API_KEY`. Keep the separate age trial and candidate search off.
2. Merge `"usaskips":20000` into the existing `OUTREACH_PROVIDER_MAX_MICROS`
   JSON object. Preserve every other rate. Each request reserves two cents
   in the estimate even if USASkips reports zero credits on a miss.
3. When ready, set `OUTREACH_USASKIPS_ENABLED=true` and check **Data sources →
   How phone and email lookups work**. This checks local configuration only.
   Each new investor lookup still needs a reviewed approval.

For two recent misses, a new bundled source can appear on both fields in
the quote even if one field predates saved provider lists. Previously tried
sources are excluded. The queue only uses approved fields. A private reply
can supply the other field during a later approved lookup for the same
person and address. Recheck suppression, email validity and phone screening.

A reply that may describe someone else stays private and rules out only its
own source for that person and address. The lookup moves on to the next approved
source, and a later lookup does not buy that reply again. A reply that marks the
requested person deceased, opted out, suppressed or a litigator stops the lookup.
A mark on a relative, someone else or a single number does not.

That stop applies to other accounts. For the platform's owner a mark only adds a
label ("opted out", "reported deceased"): the search goes on and every phone and
email found for the right person is shown, marked ones once no source had a
better one. A reply that doesn't clearly match the person asked for is shown the
same way, labeled "address doesn't match, may be someone else" or "listed under
another name, may be someone else". A saved one appears on the next Find without
being bought again. Our own do-not-contact lists work the same way. A labeled phone or
email never counts as ready to call and is never emailed, texted or sent to
Leads on its own. A number whose check failed says "DNC not checked", and the
next Find checks it again without buying it. Other accounts still see only checked numbers.

An email found when no mailbox check is left (free allowances used up, no paid
check approved) is shown to the platform's owner as "not verified yet". It is
never emailed or sent to Leads. The next Find checks that same address first and
buys nothing new while it still can't be checked. A bad address then comes off.

A trust or estate is searched as the person its name gives (`trustPerson` in
`lib/ownerSearch.ts`). One that names no full person ("Doe Family Trust") settles
as nothing found with no search. Estate answers say "from an estate, may have
died", so estates are only searched for the platform's owner.

When a free search reaches its limit, nobody waits for it. The page says
"Nothing found yet", not that the lookup failed. The approved paid
sources continue and the owner finishes with what was found. An owner still
missing something shows **Try again**, never "none found" for 30 days, and the
next Find asks only what was cut short. Paid sources that already answered are
not asked again. The platform owner's lookups use their own Exa account instead,
set as `OUTREACH_EXA_KEY` in Convex. Its searches appear in the lookup's cost
after the $10 monthly credit. Its answers are kept for 30 days, so another try does
not buy the same search again. Other accounts never use that key,
and setting it turns the older Starter key below off for everyone. Treg's
"ask again in a few seconds" is waited out, up to twice. A Treg tool that is
used up for the day is skipped until it resets while its other tools go on
(`lib/tregLimits.ts`). An owner still waiting on USASkips when its worker must
stop goes back in line under the same approval, up to six times.

A source that fails, times out or runs out of credit never holds up the sources
after it. When the platform's owner runs a lookup, no wallet is needed or
charged. The page shows them what the sources charge, leaving out searches a
source confirmed were free.

If USASkips runs out of credit, those owners stay available. Ten minutes
after the refusal, a new approval lets one owner check the account. An answer
clears the hold, and the rest need another approval. A 402 refusal does not
count as a purchase. A timeout or any other reply still blocks a repeat. Each
refused request keeps its two-cent reservation in the estimate.

USASkips runs [single traces](https://usaskips.com/skip-tracing-api/) one at a
time for the whole account, so people who need it at the same moment go in as
one list (`usaLists.ts`), at the same two cents a match. One person alone still
gets a single trace. Each person is reserved, archived and matched the same way
either way. A repeated submission uses the same key, so nobody is bought twice.
An answer that arrives after its worker stopped is saved for the owner's next
turn. The public page does not show the finished rows, so the first list is at
most five people. If one can't be read, it is kept for review and lists turn off
for a day while single traces take over. `OUTREACH_USASKIPS_LISTS=off` turns
them off by hand. Single traces allow 135 seconds for a documented 120-second
response. No webhook required.

#### Deployment rates

Set `OUTREACH_PROVIDER_MAX_MICROS` in the Convex deployment to a JSON object
mapping provider IDs to positive integer maximum costs in millionths of a
US dollar. One cent is 10,000. Verify the maximum against the active contract,
including minimum charges and rounding, before enabling a rate. Review it
again when the plan changes.

- Each HTTP attempt reserves one unit except for bulk DNC. Both
  `opensosdata` and `tracerfy` default to 100,000 per request.
- Other optional IDs are `cobalt`, `batchdata`, `enformion`, `leadmagic-mobile`,
  `hunter`, `leadmagic`, `zerobounce`, `trestle` and `twilio`.
- `tracerfy-dnc` defaults to 20,000 **per distinct number submitted** to
  [bulk DNC](https://www.tracerfy.com/dnc-scrubbing), including numbers that
  come back blocked. This is one $0.02 credit. Lower overrides disable the
  provider to prevent undercounting. Use zero to disable it explicitly.
  Already screened and locally blocked numbers skip the paid check.
  If only part of a batch fits, the queue prioritizes one number per owner.
  Unscreened numbers stay private. A phone-only paid search also requires
  enough budget for at least one new screening at the time of search.
  For example, if a $20 approval has $19.90 reserved for tracing, only
  five more two-cent checks fit.
- Missing or invalid rates block that provider. Invalid JSON blocks all paid
  requests. Contact lookups never ask Claude. OpenSOSData is not asked
  again within 30 days of a miss.
  No rates are supplied by the browser.

### Provider settings

Exa uses keyless public search by default. Treg requests require the configured
token and a zero-cost route. Free verification accounts require both dedicated
keys and an explicit allowlist in `OUTREACH_FREE_EMAIL_ACCOUNTS`. The separate
`ZEROBOUNCE_API_KEY` is the regular fallback. Exa Starter, email verification
and LeadOcean share reservations with the previous workers. Legacy pass data
and private holds remain available to the lookup queue.

For optional higher throughput, use an eligible [Exa Starter](https://exa.ai/docs/admin/billing)
team with **only free credits, no payment method and no automatic recharge**.
Create a dedicated API key and cap it at ten dollars per month. In the
Convex deployment environment, set `OUTREACH_EXA_STARTER_KEY` as a secret
and set `OUTREACH_EXA_STARTER_ONLY=true` only after verifying those conditions.
Never put a general-purpose key or a key with purchased credits here.
Exa does not distinguish paid and free balances on a search request.
Remove the flag before changing the team plan. Starter is skipped if the dedicated key or its
free-only setting is missing, or once `OUTREACH_EXA_KEY` is set.

The application reserves at most 2,500 [Lite searches](https://exa.ai/docs/admin/pricing)
per UTC calendar month across this deployment. Each request uses four
results and highlights, with no paid contact enrichment. A limited source
can leave a field for later providers in the same approved lookup.

### Regression checks

Run `npm run test:convex -- convex/outreachCosts.test.ts convex/skipTraceCosts.test.ts convex/budgetDnc.test.ts convex/contactWaterfall.test.ts convex/waterfallDiscovery.test.ts convex/waterfallOcean.test.ts convex/pausedCredit.test.ts`
from `apps/web`. These tests use synthetic records, mocked requests and an in-memory database.

### Owner age

Open **More → Check ages** to review individuals in the current selection and
optionally include additional lists. An age check has its own confirmation and
stop control. It does not run the contact waterfall. Stopping cannot recall a
submitted trial batch. Open a contact to check birth-year evidence or correct
a year. An explicitly removed year stays removed for that identity.

- **Confirmed Boomers** requires an exact birth year in 1946–1964.
- **Likely Boomers** requires the whole range of possible years to fall in 1946–1964.
  A dated age of 70 in 2026 implies 1955 or 1956. Undated text, broad ranges like 65+,
  conflicting estimates and ages reported more than ten years ago do not qualify.
- **Senior exemption** checks the current Midland owner name and mailing key,
  district owner ID and certified roll. A homeowner's own listed residence can qualify.
  Land contacts still require land and a separate qualifying homestead. A license,
  permit or past sale alone cannot establish current ownership. The exemption can
  apply to a surviving spouse. It never sets age. This filter can overlap the other two.
  Refresh the check after a new roll. Full dates of birth are never imported.

Provider settings belong in the production Convex environment. Scope them by setting
`OUTREACH_AGE_ORG_ID` to the intended organization ID. Both sources default off.
No age job submits to a paid fallback or unlocks contact data.

**LeadPost** — Automated matching of existing free enrichment results only. The public
[plan](https://try.leadpost.com/data-enrichment) describes a list upload and an age-range
field at two credits per row. No free ordering API or hard per-call spending limit was
verified. No LeadPost orders are made. Supply a private, signed HTTPS GET URL for an
existing export in Cloudflare R2 or S3 as `OUTREACH_LEADPOST_FREE_RESULTS_URL`.
The check reads the file once, in memory, without transmitting names to that service.
The signed link must remain valid during the check. Replace it after expiry. Use at
most 5,000 rows and 2 MB, with columns First Name, Last Name, Mailing Address, Mailing City,
Mailing State, Mailing Zip, Age Range and As Of Year. If the year is omitted, set
`OUTREACH_LEADPOST_AS_OF_YEAR` to the verified reference year of the export.
Duplicate identities and conflicting columns are rejected. The app never creates a file
or stores the export.

**USASkips** — [Public API](https://usaskips.com/skip-tracing-api/). Only configure
`OUTREACH_USASKIPS_TRIAL_KEY` and `OUTREACH_USASKIPS_TRIAL_ONLY=true` for a
dedicated never-funded account with the initial 25 credits, no card or recharge and no
plan. Disable before changing the account. The trial checkbox defaults off. The balance
must explicitly identify the 25 credits as free or trial and show a total of 25.
A total alone, a combined balance, prior manual reservations, or an unknown response
blocks submission. The API's public docs do not guarantee a free-credit breakdown.
If the balance is inconclusive leave this source off. Never substitute a general API key.
The deployment reserves at most one job of up to 25 eligible owners. Names and mailing
addresses are sent with random references after confirmation. The job is never automatically
resubmitted, even on timeout. Completed rows require a matching reference, returned name
and current address. No phones, emails, or provider responses are saved by the age job.

Run `npm run test:convex -- convex/ageChecks.test.ts` for the isolated synthetic tests.

## LeadOcean for company decision makers

1. Use a dedicated [LeadOcean Free key](https://app.leadocean.io/keys) with both `search` and `enrich`. Keep the account on Free without a test pack or add-ons. [The free allowance](https://leadocean.io/docs/limits) is 1,000 records once.
2. In the production Convex deployment, save `LEADOCEAN_FREE_API_KEY` and set `OUTREACH_LEADOCEAN_LIST_ID` to the ID at the end of the intended company list URL. Never put the key in a Vite variable or in source control. Removing either setting disables lookups.
3. Select the configured list and use **Find phones & emails**. The queue checks for missing fields and reuses eligible evidence before requesting further searches. Opening the list or saving settings uses no credits.

For [B2B use](https://leadocean.io/legal/terms), searches send a filing name and US cities. Each new provider search starts with [free sizing](https://leadocean.io/docs/limits) using `count=true` and `limit=1`. The worker can try the full filing name for an empty or broad search and narrow broad results by state. It skips searches that still exceed five profiles or the available balance minus one. A changed or truncated page cannot select a person. Only one strongly corroborated ID can advance to a full profile check.

- **Confirmed** requires a compatible name and location with a current employer linked to the investor, or a complete name with the officer’s exact personal filing street, unit, city and ZIP where available. Operating names can come from explicit DBAs, linked filings or an outlet whose legal taxpayer matches the owner on an active parcel. A tenant sign alone cannot establish the connection. A missing state requires stronger evidence. Street addresses and ZIP codes stay local.
- **Probable** means plausible but insufficient evidence or multiple qualifying profiles. **Rejected** includes contradictions, ineligible roles, suppressions and missing requested fields. Neither group triggers a reveal. A masked result with a unique matching affiliation and full location may advance for identity verification. The full record must pass the identity checks again before use. Only verified work emails are added. Phone candidates stay private pending separate screening.
- **LeadOcean match details** counts returned rows before reuse, profile decisions for each investor and missing fields. The **Waterfall report** shows the reason for each anonymous profile number under **Review one investor**. A profile used for two companies receives two independent decisions. Search results, IDs, street addresses and names are never written to these diagnostics. Reservations are upper bounds across attempts. The account check shows the live balance.

### Recheck saved matches without spending credits

On the configured investor list, an admin can open **Data sources → Saved decision-maker matches → Recheck saved matches**. This compares saved profiles with current local records for that list in pages of eight investors. Select **Review one investor** to compare the current result with the original report. A recheck never contacts a provider, reveals contact details, schedules work, or edits the pass. Historical reports that retained only anonymous reasons cannot be replayed.

The worker saves eligible probable profiles for **14 days**. It encrypts the provider ID, filing identity, limited name, location and employment evidence, profile position and page warnings with the deployment’s existing `MAILBOX_KEY`. No raw provider payload, cursor, email address or phone number is needed for rechecks. Access is restricted to the same organization, list, current contact and filing. A changed identity, exclusion or removal invalidates the old evidence. Expired records are excluded even before scheduled deletion. The worker tests encryption before a fresh search and stops on an unreadable snapshot. In a future approved lookup, reusable evidence avoids a duplicate search. A newly qualified person may still require a metered reveal under the remaining free allowance.

- **Company links** can come from corroborated sister-company filings, explicit owner DBAs on permits, branches sharing the exact legal taxpayer and taxpayer ID, or a current sponsoring broker tied to an independently verified named work email. A name or storefront alone is insufficient.
- **Location** uses city and state from the same record. A current personal homestead matching a separate filing can strengthen residential evidence. A business address or parcel alone cannot establish residence. No additional addresses are sent to LeadOcean.
- **Evidence scores** summarize the match on a 100-point scale. A complete name earns 35 points, a compatible partial name 25, and a weak name 5. City and state earn 10 each. Country and corroborating local records earn 5 each. A linked current employer and exact personal filing address each earn 35. Scores are capped at 100. Full confirmation requires at least 80 points and the independent identity checks above. Conflicts, competing qualifying IDs, suppression and incomplete pages override the score.
- **Completeness warnings** distinguish an oversized search before a fetch from a continuation token, depth cap, larger reported total, changed result count or invalid metadata. Multiple warnings can apply to one page. A token alone cannot establish that another profile exists. Incomplete results stay on hold, including on local recheck.

The worker checks the free account before each search and reveal. A paid
plan, insufficient balance, unexpected response or rate limit skips this source.
It never purchases credits. Remaining providers can still run for unresolved
fields within the approved lookup.
