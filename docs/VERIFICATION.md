# Verify a workflow before relying on it

The goal is to show what the app actually did: which customer was affected,
which records changed, which action was withheld and whether a retry repeated an
effect. A model-generated summary or HTTP 200 is not that proof.

## Connect and establish scope

Use the current [FetchSandbox MCP installation instructions](https://fetchsandbox.com/mcp)
for your client and authenticate with your own FetchSandbox account when required.
Root `.mcp.json` and `.cursor/mcp.json` declare the same key-free server, pinned to `0.7.34` for reproducibility, matching the Acme runner. Your client may ask you to trust/enable the workspace server. Node/npm and `npx` must be on the client process PATH; if not, follow the published platform-specific install instructions and use your local executable path in an uncommitted user configuration. Never commit a machine-specific absolute path. Authentication uses your private environment or FetchSandbox credential store.

Confirm the server connects and inspect its tool list. Repository instructions
are not a connector installation or permission grant. Do not paste keys in a PR,
chat transcript, committed `.mcp.json` or evidence file. Do not assume an `npx`
configuration works on every machine; use the published setup for your environment.

Choose one workflow in [the catalog](WORKFLOWS.md). Read its input schema,
provider clients, decision rules, agent responsibilities and action gates. The
coding agent that owns that app defines the intended business contract;
FetchSandbox supplies discovered twin/fault/fixture/observation capabilities and
records execution evidence. An LLM proposal does not establish correctness.

For each behavior, define the trigger, initial data, permitted effect, forbidden
effect and independent saved-state observation. Link the relevant agent/provider
and assertion to a check ID. Test the workflow end to end, not only its agents in
isolation. A read-only research role and an approval-controlled writer have
different expectations. Unsupported business features stay outside app scope;
missing verification machinery remains an explicit engine/setup gap.

## Existing Acme runner

Requires Node 22+, package dependencies, an authenticated FetchSandbox account at
`~/.fetchsandbox/credentials.json`, and managed-relay access. Inspect
`acme-ops/verify/relay-proof.mjs` for its pinned MCP version and credential flow.
Do not hand-edit disposable keys into source. Run from a private workstation:

```bash
cd acme-ops
npm ci
npm run check
npm test
npm run bundle
node verify/relay-proof.mjs support-escalation
```

Replace the workflow name with the selected guide. The runner launches the real
local app, binds twin provider URLs, configures its contract and observes saved
state through the managed relay. It uses network resources and FetchSandbox
usage. Read the resulting receipt and exit status; command completion alone is
not a pass. Do not run parallel proofs sharing a state file, port or credentials.
The repository's private verifier endpoints must remain authenticated and must
not be exposed by a production AgentCore routing adapter.

For another package, follow its documented runner. If it has none, inspect the
app and returned MCP schemas and build a scoped contract/adapter; do not silently
reuse the Acme contract for a different API. Record the missing runner explicitly.

The [dated duplicate-charge repeat-run record](evidence/duplicate-charge-repeat-run-20261127.json) identifies the tested source, separate receipts, cleanup observations and remaining limits. It does not certify a later checkout or an operational CI schedule.

The later [manual CI qualification record](evidence/duplicate-charge-ci-20261127.json)
retains two independent Linux executions at `eba4595`, each with 23 held checks,
stored receipt readback and cleanup on one retained internal account. These
manual runs do not establish scheduled execution or customer adoption.

### Maintainer CI qualification

The existing **Acme runtime quality** workflow has a manual hosted job for
`duplicate-charge-remediation`. Local checks run first. Hosted execution is
restricted to this repository's main branch, using the
`acme-hosted-verification` GitHub Environment. Pull requests receive no hosted
account credential. The two dated qualification entries below are separate
from a daily schedule, which is not configured.

The hosted job uses Node 22.23.4 and the runner's pinned published MCP package.
It creates one fresh attempt directory per GitHub run/attempt, serializes hosted
jobs without cancelling a running attempt, and permits one execution submission.
The runner deadline is 25 minutes with bounded cleanup; the whole hosted job has
a 35-minute limit. These are ceilings, not measured execution durations or a
price promise. Hosted submission is refused if preparation exceeds four minutes,
leaving time for the runner deadline, bounded cleanup and artifact upload. Worker
loss or GitHub cancellation can still interrupt cleanup; that attempt remains
unconfirmed and needs its owner's resource readback. An uncertain result must be inspected through the same saved
session/run, never blindly resubmitted.

Maintainers configure `FETCHSANDBOX_API_KEY` only in that Environment, using a
dedicated internal test account and the normal account/key lifecycle. The CI
operator retains the account recovery details privately, tests normal sign-in
before rotation, replaces the Environment secret, verifies a new attempt, and
revokes the old key through its existing account owner. The key is retained
between CI attempts; disposable provider credentials and environments are
separately cleaned after each attempt. Internal use is excluded from adoption
metrics. Local checks need no account; hosted execution needs an account and
managed-relay access. Public signup and an ordinary user's first hosted run
remain separate onboarding checks.

Only the seven named result/identity/cleanup JSON files listed in the workflow
are eligible for its 14-day artifact retention. Raw provider payloads, app state,
logs, credential handoffs, home directories and package caches are excluded.
Five explicitly named local failure-control outcomes are retained separately;
they test setup and lifecycle handling without executing a business workflow.
These artifacts distinguish a real 30-second runner deadline from a simulated
transport failure. They do not prove GitHub job-cancellation recovery.
Treat artifact retrieval as evidence collection: inspect the exact source,
terminal receipt, all required check outcomes and cleanup before accepting it.
Exit 2, missing artifacts, cancelled jobs, unknown cleanup or unresolved
submission state are not passes. GitHub's job status alone is not the business
verdict. Stop further hosted dispatches while investigating those outcomes;
disable the workflow and revoke the dedicated key if credential exposure is
suspected. Preserve the affected attempt and resolve only its owned resources.

Promotion requires two fresh runs on the selected source, intended-worker
failure controls and independent receipt/cleanup readback. Remove the temporary
qualification branch from the Environment policy when main is promoted; the
workflow now admits main only. Select cadence and budget from measured complete runs, and observe
two actual scheduled ticks before describing recurring execution as operational.

### Bounded scheduling admission

`acme-ops/verify/ci-admission-policy.json` records a pair of dated UTC
qualification slots, their expiry, reviewed runtime revision and two manual CI
receipts. The initial November 28, 2026 slots at 02:27 and 02:42 UTC had no
scheduled runs in the complete GitHub history read at 03:27:06 UTC, after their
03:25 final-admission cutoff. Both checks remain unmeasured; no application
failure or scheduler root cause is inferred. The [schedule observation record](evidence/duplicate-charge-schedule-20261128.json)
preserves that result separately from manual application receipts.

The single recovery proposal replaces those cron entries with November 28 at
06:17 and 07:02 UTC, with final admission at 07:25 and hard expiry at 08:00 UTC.
Activation requires the original 04:00 expiry and a fresh readback of history,
dedicated-account activity and owned resources with no unresolved attempt.
Target activation by 04:17 leaves at least two hours before the first slot; a
later merge requires another timing review. The slots are 45 minutes apart.
It retains the original epoch ID, 02:00 history start, two-candidate budget,
manual baseline and application fingerprints. No helper or runtime change is
part of this recovery. Longer merge lead time is an experiment, not an identified
remedy or a timing guarantee. If this reviewed recovery is also absent or
ambiguous, stop for platform investigation; do not keep renewing the epoch.
The corresponding cron entries take effect only when this workflow is on the
default branch; configuration is not evidence that either tick executed.
Before any scheduled hosted
submission, the existing CI job must admit it under its concurrency lock.
Admission checks the exact repository, workflow, main ref, first run attempt,
complete GitHub history and the two-slot budget. Previous failed, started but
unconfirmed, or otherwise unknown eligible attempts hold further scheduled
execution. Later queued attempts that have not started are distinguished from
already executed attempts; GitHub run-number order is not execution order.

The application source, packages, build configuration and existing contract must
match the reviewed revision. After the existing runner finishes, its own saved
source and rule-template fingerprints must match the reviewed manual baseline.
A different fingerprint holds CI even if that separate business receipt is
verified. This comparison consumes the runner's manifest; it adds no business
judge. Each admission decision is a separate retained JSON artifact and is not
an application result. GitHub history/authentication errors fail closed.

The qualification proposal permits at most two scheduled candidates across the
original and recovery windows, with
five fresh provider environments per attempt and the existing 35-minute hosted
job ceiling. Missed, late, replaced, cancelled or held ticks remain unmeasured;
do not substitute a manual rerun or reuse a prior artifact. A late original
event remains in the retained history and budget. An obsolete cron is refused
for that event. A later same-head event whose hosted job is confirmed unstarted
can coexist while the first candidate is admitted; it still consumes a candidate
and cannot permit a third submission. Mixed source heads, wrong slot order, a
rerun or a failed/unknown predecessor holds admission. Do not exclude a setup
failure to regain its candidate budget. Review exact run IDs
and receipts before promotion. The repository/account owner, Raj
(`rnagulapalle`), owns failure triage and workflow disablement; the active
implementation task retains evidence. Any later daily policy is a separate
reviewed change. Two short-interval qualification ticks would not prove an
unobserved daily cadence, public signup or external retention.

## Scenarios and evidence

| Risk | Evidence to require when relevant |
|---|---|
| Identity/tenant ownership | Allowed requester succeeds; another customer cannot change the resource |
| Business policy | Boundary inputs produce the intended automatic, approval, decline or clarify decision |
| Approvals | No gated effect before approval; authorized decision continues; stranger/reject/expiry stays withheld |
| Duplicate/replay | Stable event/run identity and one saved effect after redelivery |
| Concurrency | Concurrent **first** deliveries, separately from replaying an already-completed run |
| Provider failures | Arm an encountered operation; observe refusal, partial effects and recovery |
| Lost response | Prove the provider accepted the effect, then recovery reads it without a second effect; otherwise unmeasured |
| Restart | Restart the actual process with the same storage; observe original pending state and continuation |
| Reconciliation | Read the actual provider record/balance and compare it to the expected app state |
| Communication | Distinguish draft, accepted send, simulated mailbox and real recipient inbox |

Do not force irrelevant checks into a workflow. Preserve relevant but currently
unmeasured cases and their exact blocker. A twin test does not prove live OAuth
consent, actual SMTP delivery, all enterprise permissions or an installed Slack
trigger. Record those as separate acceptance exercises.

## Results and publication

Keep sanitized artifacts with workflow ID, app commit/version, contract path or
hash, MCP/backend version when observed, exact test command, counts by status,
receipt URL and scope limits. Disclose fixture and assertion changes. The Acme runner preserves each new result in its private attempt directory;
review its `receipt.json`, `manifest.json`, `receipt-readback.json`, `cleanup.json`
and `outcome.json` before sharing. It does not overwrite the historical files in
`acme-ops/verify/receipts`. Another
package can provide a sanitized verification record linked from its guide.

Every PR must identify affected business behavior and either link fresh relevant
proof or state the exact blocker/not-run reason. Documentation-only changes run
`python3 scripts/workflow_docs.py --check` and the local link checker. CI verifies
documentation consistency; it does not enforce that every coding client loaded
instructions, and it does not convert old or unmeasured receipts into passes.

## Maintain the catalog receipt column

The main Acme table is numbered and its receipt cells are generated by the existing
`python3 scripts/workflow_docs.py` owner from
`docs/evidence/workflow-catalog-receipts.json`. `--check` rejects table drift, a
missing audit entry, mismatched workflow identity or unsupported status labels.
The local link checker does not validate remote receipts.

Before adding/replacing an audit entry, retrieve the exact saved receipt's public
summary and inspect its workflow/app-declared version, snapshot timestamp, check
IDs, statuses and scope. Store the read-back timestamp and HTTP outcome without
secrets or provider/customer payloads. Preserve the original checked-in receipt.
Select the latest **known** matching snapshot, not an unrelated newer pass; use
Pacific dates in the catalog. This index is an audit record, not another verifier.

When no usable receipt exists, build the selected app and use its own supported
verification path. Save the actual failing, partial or passing result. If setup or
a provider gap prevents a receipt, document that exact blocker; do not invent a
URL, reuse another workflow's result or label a unit-test run as FetchSandbox proof.
A publicly readable historical receipt does not prove current main or a deployed
AgentCore runtime. Separate branch examples and Customer Operations have different
APIs and are outside the 51-row Acme receipt generator.
