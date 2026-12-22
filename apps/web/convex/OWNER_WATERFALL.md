# Free waterfall for individuals across Outreach

Open any list or All contacts in Outreach, expand **Free first pass** and select
**Individuals only**. Clear filters to use the whole list. Under
**Include other lists**, choose any additional lists, even of different types. **Run free waterfall**
shows the unique eligible count. Only **Confirm waterfall · $0** starts work.
No list ID or expected count is hardcoded. If the count looks wrong, cancel.
The standard pass keeps its own progress and report.

### Shared results

A contact belongs to one organization and can appear in multiple lists. Combined
selections count a contact once. Age edits, exclusions and matches follow that
contact. A successful public search (even without a match) is reused across lists
for the same identity. A contact-only search can be upgraded to include age.
Failed requests and pending email verifications remain retryable. Earlier searches
without a completion marker may need one new search. Local CAD data is rechecked
on each confirmed age run so a stale exemption can be cleared.

Companies are excluded even if they have a named decision maker. Licensed people
remain individuals when their brokerage is listed. A missing mailing address
prevents an automatic address match. The separate manual CSV workflow stays
limited to individual landowners.

### Deployment

The default is keyless Exa, shared with the company's existing public searches.
There is no guaranteed quota. No API credential is needed for this mode.
The Treg token already configured in Convex is used only for free email checks.
An email remains private if verification is unavailable. Phones are held
privately for separate screening. This worker never submits a paid order,
queues DNC screening, sends a message or invokes the manual CSV providers.

For optional higher throughput, use an eligible [Exa Starter](https://exa.ai/docs/admin/billing)
team with **only free credits, no payment method and no automatic recharge**.
Create a dedicated API key and cap it at ten dollars per month. In the
Convex deployment environment, set `OUTREACH_EXA_STARTER_KEY` as a secret
and set `OUTREACH_EXA_STARTER_ONLY=true` only after verifying those conditions.
Never put a general-purpose key or a key with purchased credits here.
Exa does not distinguish paid and free balances on a search request.
Remove the flag before changing the team plan. A running Starter job pauses
if its key becomes unavailable. Pause and resume to switch modes.

The application reserves at most 2,500 [Lite searches](https://exa.ai/docs/admin/pricing)
per UTC calendar month across this deployment. Each request uses four
results and highlights, with no paid contact enrichment. Exhaustion waits for
the next month. Rate limits back off with the current position saved.
Transient errors pause after four attempts. Resume after checking the
configuration. Pending Treg verification retries daily without a new search.
**Finish with saved results** ends the remaining searches using local data only.

### Regression check

From apps/web run
`TEST_WATERFALL_SCALE=1 npm run test:convex -- convex/freePass.test.ts -t "combines overlapping individual"`.
This uses synthetic owners, mocked requests and an in-memory database.
Production smoke checks only read whether an automatic pass exists and whether
Starter mode is configured.

### Owner age

**Include age checks and highlight Baby Boomers** is selected by default when
reviewing a new individual waterfall. It uses the same Exa search as phone
and email discovery. With this option enabled, owners who already have both
contact fields can still use one free search for their missing birth year.
Existing jobs retain their original scope.

Only an explicit birth year tied to the matched name and mailing address is
accepted as an exact year. Conflicting or missing years stay unknown. Open an owner to check
the source domain or enter, correct or remove the year. A removal prevents
automatic re-import for the same identity. Outreach retains the year only,
without a full birth date. The age range changes each January. The **Confirmed
Boomers** tab covers 1946–1964 inclusive. Like the other list filters, it
affects which owners are in view and never starts a search or sends a message.

### Free age checks

Open any list, expand **Free first pass**, and choose **Individuals only**.
Select additional lists before confirming. **Check ages only** runs the CAD and configured
provider checks without restarting Exa or the email queue. **Run free waterfall** also
looks for dated public age evidence during the existing Exa searches. Opening the list,
deploying, or resuming an older run never starts an age check. The age job has its own
stop button. Stopping cannot recall a submitted trial batch.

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
3. On the full investor list, open **Free first pass** and select **Check LeadOcean**. This checks only the account, scopes and balance. For an existing waiting or completed pass, **Run LeadOcean** and its confirmation start the extra step. Clear list filters first. A stopped pass stays stopped. Saving settings alone never starts a job.
4. A newly started free company pass on the configured list checks saved and linked records before LeadOcean, then uses public searches for remaining gaps. The dedicated extra step preserves the previous report and company retry time. Neither path starts other lists, creates a screening order or sends messages.

For [B2B use](https://leadocean.io/legal/terms), searches send a filing name and US cities. Each new provider search starts with [free sizing](https://leadocean.io/docs/limits) using `count=true` and `limit=1`. The worker can try the full filing name for an empty or broad search and narrow broad results by state. It skips searches that still exceed five profiles or the available balance minus one. A changed or truncated page cannot select a person. Only one strongly corroborated ID can advance to a full profile check.

- **Confirmed** requires a compatible name and location with a current employer linked to the investor, or a complete name with the officer’s exact personal filing street, unit, city and ZIP where available. Operating names can come from explicit DBAs, linked filings or an outlet whose legal taxpayer matches the owner on an active parcel. A tenant sign alone cannot establish the connection. A missing state requires stronger evidence. Street addresses and ZIP codes stay local.
- **Probable** means plausible but insufficient evidence or multiple qualifying profiles. **Rejected** includes contradictions, ineligible roles, suppressions and missing requested fields. Neither group triggers a reveal. A masked result with a unique matching affiliation and full location may advance for identity verification. The full record must pass the identity checks again before use. Only verified work emails are added. Phone candidates stay private pending separate screening.
- **LeadOcean match details** counts returned rows before reuse, profile decisions for each investor and missing fields. The **Waterfall report** shows the reason for each anonymous profile number under **Review one investor**. A profile used for two companies receives two independent decisions. Search results, IDs, street addresses and names are never written to these diagnostics. Reservations are upper bounds across attempts. The account check shows the live balance.

### Recheck saved matches without spending credits

On the configured investor list, an admin can open **Free first pass → Waterfall report → Recheck saved matches**. This compares saved profiles with current local records for that list in pages of eight investors. Select **Review one investor** to compare the current result with the original report. A recheck never contacts a provider, reveals contact details, schedules work, or edits the pass. Historical reports that retained only anonymous reasons cannot be replayed.

The worker saves eligible probable profiles for **14 days**. It encrypts the provider ID, filing identity, limited name, location and employment evidence, profile position and page warnings with the deployment’s existing `MAILBOX_KEY`. No raw provider payload, cursor, email address or phone number is needed for rechecks. Access is restricted to the same organization, list, current contact and filing. A changed identity, exclusion or removal invalidates the old evidence. Expired records are excluded even before scheduled deletion. The worker tests encryption before a fresh search and stops on an unreadable snapshot. In a future explicitly started pass, reusable evidence avoids a duplicate search. A newly qualified person may still require a metered reveal under that pass’s free allowance.

- **Company links** can come from corroborated sister-company filings, explicit owner DBAs on permits, branches sharing the exact legal taxpayer and taxpayer ID, or a current sponsoring broker tied to an independently verified named work email. A name or storefront alone is insufficient.
- **Location** uses city and state from the same record. A current personal homestead matching a separate filing can strengthen residential evidence. A business address or parcel alone cannot establish residence. No additional addresses are sent to LeadOcean.
- **Evidence scores** summarize the match on a 100-point scale. A complete name earns 35 points, a compatible partial name 25, and a weak name 5. City and state earn 10 each. Country and corroborating local records earn 5 each. A linked current employer and exact personal filing address each earn 35. Scores are capped at 100. Full confirmation requires at least 80 points and the independent identity checks above. Conflicts, competing qualifying IDs, suppression and incomplete pages override the score.
- **Completeness warnings** distinguish an oversized search before a fetch from a continuation token, depth cap, larger reported total, changed result count or invalid metadata. Multiple warnings can apply to one page. A token alone cannot establish that another profile exists. Incomplete results stay on hold, including on local recheck.

An earlier completed search without any full profiles has no historical rejection reasons. **Check LeadOcean** followed by **Run improved search** and explicit confirmation opts into a one-time retry on that company pass. It uses additional free records. Opening a report, checking the account and deploying a change cannot trigger this retry.

The worker checks the free account again before each search and reveal. A plan mismatch, insufficient free balance, unexpected response or rate limit interrupts the LeadOcean step. After resolving the issue, check the balance again and choose **Continue LeadOcean** to retry the interrupted group and any remaining groups. No automatic credit purchase or paid retry is implemented.
