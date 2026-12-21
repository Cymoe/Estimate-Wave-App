# Free email verification in Outreach

Only use accounts with **no purchases, no subscription, no payment method, no auto-recharge and no paid provider connections**. Several APIs combine promotional and paid credits. A positive balance cannot prove that a credit is free. Remove the provider from the allowlist before changing billing or adding credits. Do not enable a provider for records its terms exclude.

## Convex setup

Select the deployment serving Outreach in the [Convex dashboard](https://dashboard.convex.dev). Open Settings → Environment Variables. Add any of the following as server variables, with a separate secret key for each. Never put keys in Vite, Git, chat or frontend configuration.

| Order | Provider and key settings | Convex variable | Local reservation ceiling |
| --- | --- | --- | --- |
| 1 | [Email-Validation.org](https://email-validation.org/docs/authentication/) → API keys → server key. Keep Validate addresses and Read balance and usage. | `EMAIL_VALIDATION_FREE_API_KEY` | Up to 500 signup credits once, subject to actual balance |
| 2 | [BounceLayer](https://bouncelayer.com/dashboard/api-keys) → API Keys → live key on free plan | `BOUNCELAYER_FREE_API_KEY` | 300 per UTC month |
| 3 | [ZeroBounce](https://www.zerobounce.net/docs/api-dashboard/keys-management) → API Keys → Create a new API Key → Active. Leave the existing paid lookup variable alone. | `ZEROBOUNCE_FREE_API_KEY` | 100 per UTC month |
| 4 | [Reoon](https://emailverifier.reoon.com/) → API → create a key. Daily credits may require login. | `REOON_FREE_API_KEY` | Up to 20 daily, then up to 100 signup credits once |
| 5 | Treg uses its existing strict zero-cost route | Existing Treg configuration | Provider decides availability |

After confirming the accounts are free only, add `OUTREACH_FREE_EMAIL_ACCOUNTS` with just the approved IDs, separated by commas. The full setting is `emailvalidation,bouncelayer,zerobounce,reoon`. Unlisted providers and missing keys are skipped. No redeploy is needed. An already running or scheduled free pass can use enabled keys at its next check. This setting affects all free passes on that deployment.

## Verify without uploading addresses

As an admin open Outreach → list → Free first pass → Check free balances. This reads the four balance endpoints only. It does not start a pass or report Treg credits. A returned balance is a snapshot from the provider. Local reservations, rate limits or a failed call can reduce what is available. A refusal or an unexpected credit response skips that provider. Failed routes cool down for 15 minutes. Check the key, scope, account and balance before enabling again.

A waiting company pass resumes on its own. Use Resume free pass to continue the same queue earlier after adding keys. A paused pass stays paused until resumed. The company pass checks each distinct saved address, then searches for missing details. New company and individual email candidates also use the free verification order. An invalid or inconclusive verdict stops that check. Only clear deliverability is marked verified. No email is sent by these checks.
