# Verify a CRM write before advancing a lead

This reference is for revenue operations and automation developers. A website
lead goes to Sales. An imported lead goes to the import queue. The workflow
holds downstream work until HubSpot returns a contact ID and a separate GET
by that ID confirms all five mapped properties. The queue is a SQLite outbox.
It does not send an email, notify a customer, or touch a live CRM account.

RevOps owns the field mapping. The app operator owns the isolated workspace
and selects this reference's two inputs. The classifier is a deterministic
source rule. The writer uses the HubSpot CRM v3 contacts API and the
read-only observer reads saved SQLite state. This example has no model,
human approval or downstream dispatcher.

| Check | Input | Expected evidence |
|---|---|---|
| `baseline` | Website lead with an `example.test` address | One create returns an ID. A GET by ID reads back email, first name, last name, company and job title. The same ID is saved to SQLite and exactly one downstream item is queued. |
| `reject` | The legacy import mapping sends `job_title` instead of `jobtitle` | HubSpot rejects the write with HTTP 400. The app reports HTTP 422 and the attempt records the rejection, no contact ID, zero saved matching CRM contacts and zero downstream items. |
| `invalid_input` | Missing company | Intake returns 400 before opening a local attempt or issuing a CRM request. |
| `same_lead_replay` | Replay an identical lead ID | The second request returns 409; one successful create, one CRM contact and one outbox item. |
| `crm_duplicate` | Different lead ID submitting an existing CRM email | CRM returns 409; the old contact remains and no new outbox item is queued. |
| `crm_scope_denied` | HubSpot refuses the contact write scope | One provider 403, zero matching contacts and zero queued items. |
| `crm_rate_limited` | HubSpot continuously rate limits the write | One provider 429, zero matching contacts or queued items, and no automatic retry in this run. |

The checks start with a new owned twin and throwaway database. Correlate by
the lead ID, run ID and saved contact ID. The FetchSandbox snapshot includes
timing and sanitized requests/responses. Saved state is checked independently
of the application response. The example accepts only the two known source
types and bounded input fields (1–120 characters), with addresses reserved
for examples. It sends at most one create per SQLite lead ID. CRM rejection
or a missing/mismatched read-back leaves an audit row and holds the outbox;
timeouts are left for operator reconciliation. Recovery after a transient 429, post-acceptance response loss, token refresh, concurrent requests, restart and live-vendor behavior remain unmeasured. This workflow receives ordinary HTTP lead submissions and has no provider webhook consumer.

## Rehearse

Requirements are Python 3.11+, Node.js 22+, npm, and an authorized
FetchSandbox account. From this directory:

```sh
tools_dir="$(mktemp -d)"
npm install --prefix "$tools_dir" fetchsandbox-mcp@0.7.34
export FETCHSANDBOX_API_KEY   # Populate privately via your normal FetchSandbox setup.
python3 rehearse.py --mcp-package "$tools_dir/node_modules/fetchsandbox-mcp" \
  --evidence "$(mktemp -d)/result"
```

The runner binds the app on loopback, opens a short-lived FetchSandbox managed
relay, installs this run's private test credentials in memory, checks
authenticated read-back and submits a single frozen contract. It records the
exact Git revision, rule outcomes, and observed CRM request IDs and timestamps. It closes the relay and removes
the temporary database. Dispose of the run's isolated provider resources from
your account when done. The application is intentionally available only
during this rehearsal and rejects non-FetchSandbox provider URLs. The receipt
is durable. An exported app, a long-running public service or a vendor
test-org run would need a separate verified setup. Use this only with
test records, since run evidence can be shared publicly.

## Measured reference run

The [December 12 FetchSandbox receipt](https://fetchsandbox.com/runs/ec860a516d?flow=vr_496bc3858a2c459094fdc801f09c02af)
records source revision [02846cf](https://github.com/fetchsandbox/playground/tree/02846cf9e3ceeef89c605cba2fa54f63ce6ffab0/apps/hubspot-lead-readback)
and the production FetchSandbox backend `fe8f9dc0`. Both declared checks
passed. The successful create was followed by an independent GET by ID
that matched all five fields and one downstream queue item. The rejected
mapping returned HTTP 400 from the twin and resulted in zero matching CRM
contacts and zero queue items. The top-level outcome is inconclusive
because the run does not cover the rest of the workflow's production risks.
The request timestamps are verifier-recorded. Timestamps inside simulated
HubSpot objects are provider fixture values. No HubSpot test-org or
production-portal write was performed.

The [expanded December 12 receipt](https://fetchsandbox.com/runs/fef5bb130f?flow=vr_eed3209ef0ba482d9ddaeee0d366af7e) records
app source revision `03ce461` and the same backend `fe8f9dc0`.
All seven declared checks passed and the archived HubSpot calls independently
matched two successful creates, two by-ID field read-backs, one each of HTTP
400/409/403/429, and no extra provider attempts. The overall verdict remains
inconclusive because broader workflow coverage was outside this rehearsal.
