# Free waterfall for individual landowners

Open a land list in Outreach, expand **Free first pass** and select
**Individual landowners only**. Clear filters to use the whole list. Under
**Include other lists**, choose the second land list. **Run free waterfall**
shows the unique eligible count. Only **Confirm waterfall · $0** starts work.
No list ID or expected count is hardcoded. If the count looks wrong, cancel.
The standard pass keeps its own progress and report.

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

**Find birth years and highlight Baby Boomers** is selected by default when
reviewing a new individual waterfall. It uses the same Exa search as phone
and email discovery. With this option enabled, owners who already have both
contact fields can still use one free search for their missing birth year.
Existing jobs retain their original scope.

Only an explicit birth year tied to the matched name and mailing address is
accepted. Conflicting or missing years stay unknown. Open an owner to check
the source domain or enter, correct or remove the year. A removal prevents
automatic re-import for the same identity. Outreach retains the year only,
without a full birth date. The age range changes each January. The **Baby
Boomers** tab covers 1946–1964 inclusive. Like the other list filters, it
affects which owners are in view and never starts a search or sends a message.
