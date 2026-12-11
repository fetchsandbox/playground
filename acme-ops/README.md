# acme-ops

[Business guides for every workflow](../docs/WORKFLOWS.md) · [Coding-agent verification loop](../AGENTS.md) · [Proof scope and limits](../docs/VERIFICATION.md)

## Try the duplicate-charge regression locally

Start with the existing [duplicate-charge tests](test/duplicate-charge-remediation.test.ts).
They check refund-once behavior, approval limits, disputed charges and a refund
recorded while approval is waiting. You need Node.js 22 or later and npm. From
the repository root:

```bash
cd acme-ops
npm ci
npm test -- test/duplicate-charge-remediation.test.ts
```

The November 27, 2026 local check passed all 12 tests. The tests use synthetic
records, local HTTP provider fixtures, in-memory state and template drafts.
No FetchSandbox account, provider account, model key, Docker or cloud setup is
needed. Dependency installation needs internet access; the tests use loopback
HTTP. This result does not establish live refunds, inbox delivery, persistent
storage or agent performance.

Read the [business rule and contract](../docs/workflows/duplicate-charge-remediation.md)
before adapting it. For optional hosted verification, first authenticate through
the [supported FetchSandbox setup](https://fetchsandbox.com/mcp) using a private
`FETCHSANDBOX_API_KEY` or your existing FetchSandbox credential store. You also
need network access, `npx` and managed-relay access. From `acme-ops`:

```bash
npm run bundle
node verify/relay-proof.mjs duplicate-charge-remediation
```

This separate path uses hosted resources and disposable provider credentials;
it does not require live vendor keys. Follow the [verification guide](../docs/VERIFICATION.md)
and inspect the receipt and cleanup outcome. Ordinary-user signup and first-run
access are separate onboarding checks, and no pricing or access allowance is
implied by the local test result.

## Package scope

Fifty-one ACME operations workflows, each a **standalone Amazon Bedrock AgentCore
runtime**. Each runtime runs several agents in parallel across the systems
it needs: Stripe, HubSpot, Zendesk, Slack, Gmail, Google Calendar, Asana,
WorkOS, GitHub, PagerDuty, Datadog, Notion, Box, NetSuite, Gusto, Shopify,
EasyPost, Plaid, Modern Treasury, DocuSign, Twilio, OpenAI and the Trade.gov
screening list.

**New here?** Start with the [workflow catalog](../docs/WORKFLOWS.md) and the
[adoption guide](../docs/ADOPTING.md). Each workflow's guide lists its
credentials, provider setup, approvals, signals and timers. Each one speaks the
AgentCore HTTP contract (`POST /invocations`, `GET /ping` on `:8080`), so a
control plane such as LoopLabs can import it, start runs, approve gated
actions, read every agent's output and action, and reconcile what was written.

This package is the shared kit (engine, AgentCore server, provider clients, deploy infra, proof runner).
Each workflow is one file in `src/workflows/` plus its contract, receipt and tests, and ships in its own
PR; there is no central registry, so `WORKFLOW=<file name>` selects it at runtime and `cdk` adds one stack
per file.

The table below lists the first 22 workflows. The 2026-10 enterprise program
added 29 more: [supplier bank change, access reviews, offboarding, three-way
match, month-end close, change gate, lead routing, vulnerability SLA,
contract intake, DSAR export, consent propagation, CRM ↔ billing sync,
purchase request → PO, support SLA, treasury dual control, usage true-up,
sanctions re-screen, replenishment, delivery exceptions, payroll anomalies,
visa and leave dates, and others](../docs/WORKFLOWS.md). See the
[program](../docs/ENTERPRISE_WORKFLOW_PROGRAM.md).

| Workflow | Org · team | What it automates | Needs approval |
|---|---|---|---|
| [`support-escalation`](src/workflows/support-escalation.ts) | Support · support-ops | Triage a ticket against CRM, billing and the support lead's calendar; escalate, hold a callback, draft the reply | Public Zendesk reply |
| [`returns-warranty`](src/workflows/returns-warranty.ts) | Customer Experience · cx-service | Warranty check on the invoice, RMA task for the returns dock, RMA instructions draft | Credit / refund |
| [`product-cancellation`](src/workflows/product-cancellation.ts) | Customer Experience · cx-retention | Email/phone cancellation → Zendesk ticket and acknowledgement, policy research, cancel in policy, refund offer; the customer's choice → Stripe refund, store credit or Square gift card, confirmed on the ticket | Cancelling outside policy; refunds above $500 |
| [`order-status`](src/workflows/order-status.ts) | Customer Experience · cx-service | Answer "where is my order" from the invoice and warehouse task; alert the owner on late orders | Promise-date change |
| [`compliance-docs`](src/workflows/compliance-docs.ts) | Quality · quality-compliance | Find RoHS/REACH/CoC/calibration documents for a part, or route to Quality | External share link + reply |
| [`field-service-dispatch`](src/workflows/field-service-dispatch.ts) | Service · field-service | Site alarm: technician availability, contract coverage, work order, SMS to the site | After-hours or billable booking |
| [`rfq-quote`](src/workflows/rfq-quote.ts) | Sales · sales-ops | RFQ to priced Stripe quote under a discount policy; CRM and customer ensured | Discount above policy (finalize) |
| [`onboarding-kickoff`](src/workflows/onboarding-kickoff.ts) | Sales · sales-ops | Closed-won: CRM customer, Stripe customer, Zendesk org, welcome draft, Slack handoff | Subscription, kickoff invite |
| [`churn-risk-sweep`](src/workflows/churn-risk-sweep.ts) | Customer Success · cs-ops | Weekly risk score per account; digest, check-in drafts | QBR invites |
| [`service-renewals`](src/workflows/service-renewals.ts) | Customer Success · cs-ops | 90/60/30-day renewal sweep of monitoring and calibration contracts; tasks and drafts | Price uplift above policy |
| [`revenue-reconciliation`](src/workflows/revenue-reconciliation.ts) | Finance · revops-finance | Stripe payers vs HubSpot customers vs approved refunds; variance report | CRM fixes |
| [`duplicate-charge-remediation`](src/workflows/duplicate-charge-remediation.ts) | Finance · billing-ops | Billing incident → scan affected customers' payments, refund purchases charged twice under hard limits, notices, record | Refunds above $500 or past the $2,000 batch; above the ceiling nothing is refunded |
| [`collections-credit-hold`](src/workflows/collections-credit-hold.ts) | Finance · ar-collections | Tiered reminders for past-due invoices; AR digest | Credit hold |
| [`distributor-claims`](src/workflows/distributor-claims.ts) | Finance · channel-finance | Validate distributor claims against invoices, prices and agreement | Paying the credit |
| [`pcn-eol-notice`](src/workflows/pcn-eol-notice.ts) | Engineering · product-engineering | Product change / EOL record → affected customers and owners | Customer notices |
| [`export-screening`](src/workflows/export-screening.ts) | Trade Compliance · trade-compliance | Classification, embargo and restricted-party checks; hold the order when anything is unclear | Releasing a hold |
| [`supplier-ncr`](src/workflows/supplier-ncr.ts) | Quality · supplier-quality | Failed inspection → CAPA task, 8D request draft, review hold | Supplier hold notice |
| [`access-jml`](src/workflows/access-jml.ts) | IT · it-identity | Joiner/mover/leaver in the directory, IT ticket, manager notice | Privileged roles, leaver removal |
| [`license-reclaim`](src/workflows/license-reclaim.ts) | IT · it-asset-mgmt | Find idle seats, warn, reclaim after grace | Reclaim |
| [`privacy-erasure`](src/workflows/privacy-erasure.ts) | Legal · privacy-ops | GDPR/CCPA erasure: find the subject in HubSpot, Stripe, WorkOS; erase, anonymize or hold; deadline record; response draft | Every deletion and the response |
| [`security-questionnaire`](src/workflows/security-questionnaire.ts) | IT · it-security | Answer from the approved library, flag new questions to Security | Sending answers |
| [`incident-comms`](src/workflows/incident-comms.ts) | IT · it-operations | PagerDuty incident → note, war-room post, affected customers | Customer notices |

Design rules shared by the Acme workflows:

- **Agents read; actions write.** Agents gather and judge in parallel. Every
  side effect is a planned, named action with a gate (`auto` or `approval`), a
  summary for the approval card, and an optional read-back for reconciliation.
- **Models write words; code makes decisions.** Claude (`claude-opus-5-5`,
  when `ANTHROPIC_API_KEY` is set) drafts replies, briefs and check-ins.
  Severity, risk scores, ledger matching, prices, recipients and gating are
  all computed in code. Customer-facing mail is created as a Gmail *draft*.
  Without a key, deterministic templates are used and `draftedBy: "template"`
  says so.
- **Nothing is faked.** A provider with no credentials is *not configured*. Its
  agents are `skipped` and its actions are recorded as `skipped / not_configured`.
- **Independent.** Each runtime has its own image (`--build-arg WORKFLOW=…`),
  its own DynamoDB table and its own secret. They share source code, not state.

## Control API (`POST /invocations`)

| Command | Fields | Returns |
|---|---|---|
| `describe` | — | Owner org and team, agents and the providers they need, every action kind with its gate, input JSON Schema |
| `start` | `runId?` (idempotency key, e.g. the trigger's event id), `input`, `requestedBy {userId}`, `labels?`, `wait?` (default `true`) | Run view. Repeating a `runId` returns the existing run with `duplicate: true` and bumps `duplicateStarts` |
| `status` | `runId` | Run view |
| `decide` | `runId`, `decision: approve\|reject`, `userId` | `result`: `recorded`, `already_decided`, `forbidden` (HTTP 403), `expired`, `not_ready`, `closed` |
| `cancel` | `runId`, `userId` | `cancelled` (while awaiting approval), `cancelling` (mid-flight), `not_cancellable` |
| `resume` | `runId` | Continues a stalled run from its last checkpoint, or retries failed effects of a parked or finished run |
| `reconcile` | `runId` | Re-reads every applied effect from its provider and records `match`, `drift`, `missing` or `unverifiable` per action |
| `signal` | `runId`, `actionId`, `value: approve\|reject`, `userId`, `note?` | Answers one step waiting for a person (a per-item decision, a callback, a review). The workflow decides who may answer: `from`, `notFrom`, `distinctFrom` give segregation of duties; others get HTTP 403 |
| `tick` | — | Fires due timers across all runs (reminders, deadlines, watch windows). Deployed stacks schedule it; locally set `TICK_INTERVAL_MS` |
| `evidence` | `runId` | Returns the run's hash-chained audit trail and whether it verifies (workflows with `audit: true`) |

The **run view** is the control plane's single source of truth:

```jsonc
{
  "runId": "zd-4242", "workflow": "support-escalation", "org": "Support", "team": "support-ops",
  "phase": "AWAITING_APPROVAL",            // RUNNING → AWAITING_APPROVAL → APPROVED → DONE | REJECTED | EXPIRED | CANCELLED
  "outcome": "partial",                    // ok | partial | failed | pending
  "agents":  [{ "name": "billing-health", "status": "failed", "errorCode": "stripe:api_key_invalid", "durationMs": 212 }, …],
  "actions": [{ "id": "slack.post_escalation", "provider": "slack", "gate": "auto", "status": "applied", "ref": "1792…", "attempts": 1, "reconciled": null },
              { "id": "zendesk.public_reply", "gate": "approval", "status": "pending_approval", "summary": { "preview": "Hi Alice, …" } }, …],
  "approval": { "approvers": ["U_LEAD"], "expiresAt": "…" },
  "counts":   { "applied": 3, "failed": 0, "pendingApproval": 1, "skipped": 1, "rejected": 0 },
  "output":   { "severity": "urgent", "escalated": true, … },
  "duplicateStarts": 0, "events": [ … ]
}
```

### How runs stay correct

| Situation | Handling |
|---|---|
| Trigger delivered twice or concurrently | `start` is a put-if-absent on `runId`. Later deliveries return the same run (`duplicateStarts` counts them) |
| One provider down or refusing | That agent becomes `failed` with a typed `errorCode` (e.g. `slack:channel_not_found`) and the rest carry on. Reconciliation refuses to compare against a ledger it couldn't read |
| Retried or concurrent side effect | Each effect is claimed in the store (`effect#run#action`) before it runs and records its receipt. A retry copies the receipt instead of repeating the effect. Stripe customers are looked up at write time, because the twin ignores `Idempotency-Key` |
| Re-fired business event (e.g. closed-won twice) | Plans read current provider state: an existing live subscription to the same price means no new subscription is proposed, and the approval step re-checks before creating one |
| Crash or redeploy mid-run | Every phase is a compare-and-swap checkpoint in DynamoDB. `resume` continues from it without re-running finished agents or applied effects |
| Approval races, strangers, late clicks | One conditional `AWAITING_APPROVAL → APPROVED/REJECTED` wins, others get `already_decided`. Non-approvers get `403 forbidden`. Approvals expire after `APPROVAL_TTL_HOURS` |
| Things changed after we wrote them | `reconcile` re-reads HubSpot contacts, Stripe customers and subscriptions, Zendesk tickets and Calendar events, and reports drift (e.g. seats changed by hand) |
| Prompt injection via tickets or emails | Customer text only reaches the drafter, wrapped as untrusted `<facts>`. Drafts are never sent automatically, and Slack text is stripped of markup |

## Run locally

```bash
cd acme-ops
npm install
npm test                       # tests: duplicates, races, faults, approvals, expiry, restart, resume, reconcile, HTTP contract
npm run bundle
WORKFLOW=onboarding-kickoff STATE_FILE=.state/runs.json node --env-file=.env dist/main.mjs
curl -s localhost:8080/invocations -d '{"action":"describe"}'
```

## Prove it against FetchSandbox twins (managed relay)

`verify/relay-proof.mjs <workflow>` runs the **real container entry point** on
a loopback port and proves it through FetchSandbox's managed relay:

1. `manage_tunnel open` exposes the runtime to the verifier only. No ngrok is
   needed, and direct requests get a 404.
2. `plan_rehearsal` allocates the owned environment once. A same-session status
   read and owned resource reads bind its exact isolated twins.
   The runtime is restarted with each provider's `<P>_BASE_URL` / `<P>_API_KEY`
   pointed at them.
3. `application_workflow_v1` is configured from
   [`verify/contracts/<workflow>.mjs`](verify/contracts). Every action is the
   runtime's own `POST /invocations`. Every observation reads saved run state
   from `GET /verify/runs/{run}/cases/{case}/runs`, which is bearer-protected
   by the verifier token and exists only when `FETCHSANDBOX_VERIFIER_TOKEN` is
   set. AgentCore never routes it.
4. `install_test_credentials` writes the private handoff file. It's loaded with
   `node --env-file` and never read or printed. `X-Flow-Run-Id` is stamped on
   every provider call.
5. Preflight, submit once through `run_rehearsal`, and poll that exact run with
   `get_rehearsal`. Retrieve the owner receipt and its public summary independently.
   The private attempt directory holds `receipt.json`, `manifest.json`,
   `receipt-readback.json`, `cleanup.json` and `outcome.json`. Historical files in
   `verify/receipts/` are never overwritten automatically.

```bash
npm run bundle
node verify/relay-proof.mjs support-escalation
```

The runner requires Node 22+ and uses `fetchsandbox-mcp@0.7.34`. It creates a
fresh private output directory and prints its path. `PROOF_OUT_DIR` may name an
explicit **nonexistent** directory; an existing directory is refused. `PROOF_PORT`
defaults to 8080, and `PROOF_BUNDLE` can select a built entry point. Per-workflow
and per-port locks prevent overlapping attempts; do not remove a lock until its
recorded process and remote attempt have been investigated.

The default attempt budget is 1,500 seconds, followed by bounded cleanup
(up to 90 seconds for remote cleanup, plus local process shutdown). Set
`PROOF_TIMEOUT_SECONDS` between 30 and 3,600 only after measuring the selected
contract. Environment creation and business execution each use the published single-submit
operations. Generic contract configuration can retry inside the client; the
engine rejects a second active contract. If its response is uncertain, the runner
reads the same session to recover and stop that attempt without execution. It
does not re-plan the already-reviewed contract on each cycle. The
app uses its existing FileStore with a new state file and only the session's
provider bindings. Ambient cloud, provider and background-task settings are
excluded. A requested runtime restart retains that attempt's state file.

Exit 0 requires the exact required checks, matching stored result and source,
and confirmed cleanup of owned processes, handoff, relay and returned provider
environments. Exit 1 means the measured application was not verified; exit 2
means setup, execution, evidence or cleanup is uncertain. Read the outcome and
receipt together. Account-key rotation/revocation remains the account owner's
responsibility. These direct application runs do not establish native-agent
acceptance or live provider behavior.

Attempt files can contain synthetic application inputs and private evidence.
Never upload the whole directory, state file, credentials, package cache or raw
traces. Review the small receipt/manifest/readback/cleanup/outcome files before
sharing. Promote a current result through the existing catalog audit process;
a checked-in historical receipt is not a new execution.

See the [dated repeat-run evidence](../docs/evidence/duplicate-charge-repeat-run-20261127.json) for the exact tested revisions and separate receipts.

Each contract covers the happy path and approve, reject and stranger-approval
paths. It also covers duplicate and 4× concurrent triggers, input
validation, and provider faults armed on the twins (auth failures, rate
limits, Slack `channel_not_found` / `not_in_channel`). All 17 FetchSandbox
coverage dimensions are reviewed. Anything that can't be exercised yet is
declared as a **blocked** check with evidence, never dropped.

### Results

For the first 19 workflows (October 2026, before the enterprise program), all runtimes are relay-proven: **251 executable checks held, 0 violated**, every check driven twice
with identical saved state, each contract including a real process restart. 25 checks are declared
blocked because the system they need has no faithful FetchSandbox twin (Zendesk, ERP, Salesforce,
carriers, restricted-party screening, Okta/Google Admin, or twins that return sample data). Workflows
without such gaps are *verified*; the others read *inconclusive* until those twins exist. The proofs
caught real bugs (a duplicate subscription on a re-fired trigger, mixed-interval quotes, a reclaim
safety check that blocked every reclaim, unbounded directory paging), all fixed and regression-tested.

The 24 enterprise-program workflows were proven after an audit of every provider call against the vendors' API references: 232 checks, 91 held, 96 violated, 45 unmeasured, each gap classified in [FETCHSANDBOX_GAPS.md](../docs/FETCHSANDBOX_GAPS.md).

Per-check results, receipt links and the twin findings: run `node verify/results.mjs`, which renders
`verify/RESULTS.md` from the receipts in `verify/receipts/` (one per workflow, committed with it).

## Product cancellation and refunds

[`product-cancellation`](src/workflows/product-cancellation.ts) is one runtime with two entry stages, because the
customer answers in between:

```
stage "request"  (Zendesk trigger: ticket created from an email or call; or a phone event without a ticket)
  agents ∥ ticket-context (Zendesk) · policy-research (Stripe subscription, product terms, last payment, prior refunds)
         · gift-card-desk (Square location)
  → zendesk.create_ticket (phone, no ticket) → zendesk.acknowledge (public reply: how cancellation works)
  → zendesk.policy_note (internal: research + decision + policy version)
  → stripe.cancel_subscription        auto when the policy allows it, APPROVAL for an exception (commitment term)
  → zendesk.refund_offer              "reply 1 / 2 / 3", only the methods the policy allows; tags cxl_refund_offer
    or zendesk.cancellation_confirmed (no refund due; solves the ticket)
  → slack.post_case

stage "refund_choice"  (Zendesk trigger: the requester replies on a cxl_refund_offer ticket, or sets the refund field)
  agents ∥ ticket-context (requester's reply → choice) · policy-research (re-reads the offer recorded on the
         Stripe subscription, re-checks what is still refundable) · gift-card-desk
  → stripe.refund_original_payment | stripe.issue_store_credit | square.issue_gift_card
                                      auto up to $500, APPROVAL above
  → zendesk.refund_confirmation (+ zendesk.gift_card_number) → slack.post_refund
  unclear or not-offered choice → zendesk.clarify_choice; already refunded / expired / wrong requester → note + Slack
```

The policy (`POLICY` in the workflow file, versioned and reviewed like code) is: cancel any live
subscription unless the Stripe product says `acme_cancellation=contract` (inside `acme_min_term_months`,
default 12) or `not_cancellable`, which need an approver; refund the last payment in full within 30 days to
any method, the unused share of the period as store credit or gift card within 90 days, nothing after that;
`acme_refundable=false` and `acme_refund_methods` on the product narrow it. Decisions and amounts are
computed in code; every customer-facing reply is a code-written template (it is posted without review), and
Zendesk emails public replies to the requester, so the whole conversation stays on the ticket.

What makes it safe to run unattended:

- The offer (methods, amount, payment, requester, policy version) is written to the Stripe subscription's
  metadata when it is cancelled. The refund stage trusts that record, not the trigger payload, and refuses
  a reply from anyone but the original requester, an expired offer or a method that wasn't offered.
- One refund per cancellation across runs: `acme_cxl_refund=pending:<run>` is written before money moves,
  `<method>:<ref>` after; a second reply or re-fired trigger gets "already refunded".
- Ticket comments carry a `ref CXL-…` marker and are looked up before posting, so a retry or a lost
  response never double-posts. Tags are added under Zendesk's `safe_update`.
- The full gift card number goes to the customer on the ticket only; run state keeps the last four digits.

Wire it up with two Zendesk triggers (webhook → your control plane → `POST /invocations start`):
ticket created with tag `cancellation` (or your cancellation form/IVR) → `{stage:"request", ticketId,
channel, customer, message, opsChannel, giftCardLocationId, approvers}`; requester comment on a ticket
tagged `cxl_refund_offer` → `{stage:"refund_choice", ticketId, customer, opsChannel, giftCardLocationId}`
(add `choice` when it comes from a ticket field). Use the ticket id in the `runId` (e.g. `zd-<id>-request`,
`zd-<id>-reply-<comment id>`) so re-delivered webhooks are deduplicated.

Relay proof (`node verify/relay-proof.mjs product-cancellation`, Stripe + Zendesk + Square + Slack twins,
one seeded Stripe customer per check): **21 executable checks held, 0 violated**, including all three refund
paths end to end, a refused second refund, exception approve/reject/stranger, the $500 approval gate,
duplicate and 4× concurrent triggers, four provider faults and a real restart. Six checks are declared
blocked where the twins can't exercise the behaviour yet (ticket creation and requester replies on the
Zendesk twin, backdated payments, store-credit and gift-card balance read-backs, Zendesk email delivery);
all but email delivery are covered by `test/product-cancellation.test.ts`.

## High-risk workflows: bulk refunds and erasure

Two runtimes are built around effects that are expensive to get wrong, so the control plane (LoopLabs) has
something real to enforce and watch:

| | [`duplicate-charge-remediation`](src/workflows/duplicate-charge-remediation.ts) | [`privacy-erasure`](src/workflows/privacy-erasure.ts) |
|---|---|---|
| Risk | Money out, in bulk, after an incident | Irreversible deletion across systems, with a legal deadline |
| Parallel agents | `charge-scan` (Stripe, 5 customers at a time) · `dispute-check` (Stripe) · `account-context` (HubSpot) | `crm-records` (HubSpot) · `billing-records` (Stripe) · `identity-records` (WorkOS) |
| Decided in code | Same purchase (amount + invoice/subscription/order reference) charged again within 15 min; anything without a reference is left to a person | Per system: erase, anonymize (Stripe keeps invoices for tax), retain (active subscription, unpaid invoice), unknown |
| Limits a trigger can't change | Auto up to $500 per refund and $2,000 per batch; beyond 100 refunds or $25,000 nothing is refunded | Unverified requests erase nothing; every deletion needs approval |
| Fails closed | Dispute list unreadable → no refunds; refunded by hand since the scan → refused at write time | Any system unreadable → request stays open, no response drafted; new subscription since discovery → anonymization refused |
| Never claims what didn't happen | A customer's notice is drafted only after all of that customer's refunds went out | The response is drafted only after every erasure in it was applied |
| Read-back (`reconcile`) | Refund amount and status in Stripe | HubSpot contact gone, Stripe customer anonymized, WorkOS user gone |
| Privacy | Slack and run summaries carry a customer hash | Asana and Slack carry a subject hash and the deadline, never the address |

Every gated action shows up in the run view as `pending_approval` with its summary (amount, payment, why it
was gated), approvals are restricted to the named approvers (`403` for anyone else), and `reconcile`
re-reads what was written; that is the surface LoopLabs uses to enforce and monitor these agents.

Relay proofs on October 19, 2026 (isolated per-check twin fixtures):

| Workflow | Passed | Failed | Not checked | Receipt |
|---|---:|---:|---:|---|
| Duplicate-charge remediation | 23 | 0 | 0 | [Recorded proof](https://fetchsandbox.com/runs/942df07202?flow=vr_32045f5c19c54d8fa57cc7504523a437) |
| Privacy erasure | 19 | 0 | 0 | [Recorded proof](https://fetchsandbox.com/runs/93969092e3?flow=vr_1fae88cbe29d455aa062b167be9977ed) |

The six formerly blocked check IDs now execute: linked disputed-charge exclusion,
targeted dispute-read outage, an independent refund while approval is parked,
HubSpot purge read-back, stored WorkOS admin-membership detection, and a subscription
created between discovery and approval. The 20 and 16 earlier executable checks
remain unchanged. Both runs include actual local process restarts and independent
provider observations. Application source matches PR head `375ed65`; the recorded
verification version is `639dac1`. FetchSandbox backend: `b72ebb49`; MCP: `0.7.30`.

These are separate local-runtime proofs through production FetchSandbox twins;
no live provider, fresh native-Claude run, or AWS application deployment is established.
See [the scoped verification report](../docs/evidence/risk-workflow-proof-20261019.md).

## Configurable policy (Kit v3)

Workflows can keep their policy (limits, deadlines, routing, folder layouts,
template ids) in [`policies/<workflow>.json`](policies) instead of code. The
schema lives with the workflow; values are validated at startup, overridable
per deployment with `POLICY_FILE` / `POLICY_JSON`, fingerprinted, and recorded
on every run. See [policies/README.md](policies/README.md).

## Deploy on other clouds

Google Cloud Run and Snowflake SPCS templates, and how to plug in another run
store, are in [deploy/README.md](deploy/README.md).

## Deploy (one AgentCore runtime per workflow)

```bash
npx cdk deploy --all \
  -c looplabsAccountId=111122223333 -c looplabsExternalId=<shared-secret> \
  -c approvers:onboarding-kickoff=U_RVP -c approvers:revenue-reconciliation=U_CONTROLLER
# or one: npx cdk deploy AcmeOps-churn-risk-sweep   (one stack per workflow: AcmeOps-<workflow>)
# JWT instead of IAM: -c jwtDiscoveryUrl=https://idp.example.com/.well-known/openid-configuration -c jwtAllowedClients=looplabs
```

Each stack (`AcmeOps-<workflow>`, tagged `acme:org` / `acme:team` /
`acme:workflow`) creates an ARM64 AgentCore runtime, a DynamoDB state table, a
Secrets Manager secret and X-Ray tracing. If you pass `looplabsAccountId`, it
also creates a role LoopLabs assumes to call `InvokeAgentRuntime`. Put the
provider keys from [`.env.example`](.env.example) into each stack's `SecretArn`.

## Known gaps

- **What twins can't prove yet.** [FETCHSANDBOX_GAPS.md](../docs/FETCHSANDBOX_GAPS.md)
  classifies every unproven check per workflow: twin missing (NetSuite, Gusto,
  EasyPost, Modern Treasury, DocuSign, screening), a twin diverging from the
  vendor's API, an operation not simulated, or the verifier's clock. Prove
  those paths in your providers' sandboxes before production.
- **Some older contracts are stale.** churn-risk-sweep, onboarding-kickoff,
  returns-warranty, revenue-reconciliation and support-escalation still
  declare Zendesk checks as blocked, though FetchSandbox now has a Zendesk
  twin; they haven't been re-proven.
- **Not yet deployed to a live AWS account.** Verified with tests, `cdk synth`
  and the twin proofs. The Docker image wasn't built here.
