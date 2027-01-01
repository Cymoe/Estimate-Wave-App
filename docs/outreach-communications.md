# Outreach communications

The Communications link sits above an existing Outreach list. The same contact has one timeline across lists. The owner can return to the list or switch to the full book. The table, filters, column order, campaign approval and contact records are unchanged.

## Test without a live account

Build the web workspace with INBOX_DEMO=1 or use a Vercel preview build. Open /communications-preview.html. The examples are fictional. Changes only live in memory. Reset demo starts over. This separate entry never initializes the main application or a provider client. A normal production build omits it. Other preview routes still use the shared live backend.

## Private activation after release approval

- Set only OUTREACH_INBOX_ORG_ID on the backend to the confirmed organization ID. Cross-check the company, owner membership and research list before enabling. Never put customer details, IDs, destinations or credentials in this repository, the web bundle, task arguments or logs.
- The account must be active, funded or unlocked and owned by the sole platform owner. Only that signed-in owner can open or manage this view. The backend enforces the same scope on every query, edit and inbound request. An absent setting disables the feature.
- Verify the link under Outreach for the intended account and its absence in a second account. Confirm that a saved research draft displays as unsent. Do not test using a real customer.
- The planner uses rules over saved activity. It calculates next steps on read, reacts to new activity, and refreshes dates at Central midnight while open. Reminders are internal. Review drafts cannot enroll in delivery. The center never calls a send API, requests an enrichment or schedules customer contact. Existing separate delivery tools are unchanged.
- The timeline shows recent activity and flags shortened history. Load more to include older contacts in search and counts. Only the latest email reply is available for older contacts. When Outreach already captures replies it now retains earlier ones as newer ones arrive. A direct Gmail inbox still needs manual logging. Notes on the legacy contact and linked lead are snapshots. Tapping a phone link is not proof of a call.
- Revoking the single organization setting disables the view and ingress. If a live number has already been connected, restore its previous safe routing before revoking the setting. No data migration or table deletion is needed.

## Optional dedicated line

Only after separate authorization for the line, usage fees and routing, confirm an available US local 432 number with voice and SMS support. Use its own account or subaccount. Complete applicable registration and consent controls before any future outbound messaging work. No outbound messaging is implemented in this center.

Set OUTREACH_INBOX_NUMBER and OUTREACH_INBOX_FORWARD_TO privately on the backend to distinct E.164 US numbers. Configure OUTREACH_INBOX_ACCOUNT_SID, OUTREACH_INBOX_AUTH_TOKEN and OUTREACH_INBOX_BASE_URL there too. The origin is the exact public HTTPS origin of the receiving backend, without a path, query or trailing slash. Do not change shared voice, office, recruiting, email or lead-agent settings.

Configure only the new number. Voice uses POST /outreach/inbox/voice. The response supplies /outreach/inbox/voice/status as the Dial action. Messaging uses POST /outreach/inbox/sms. Check that the carrier has no unrelated fallback, Studio flow or automatic response. A provider can handle regulatory opt-outs independently. The SMS handler returns empty TwiML. No recordings. A missing completion callback leaves an initial call event only. No estimate of whether a person answered is made.

Provider ID retries coalesce. Only an unambiguous structured number in a small book is matched automatically. For larger books or unknown numbers use Unmatched. Verify identity before linking. Recorded stops block follow-up in the center. Messages from a personal device, old SMS bodies that were never stored, media attachments and unconnected mailboxes are not synchronized. Unmatched numbers are not inferred from research text.
