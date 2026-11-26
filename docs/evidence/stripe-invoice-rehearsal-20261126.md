# Stripe invoice guided rehearsal: setup record and proposed contract (November 26, 2026)

**Status: blocked before execution. No receipt was produced.** This file is the
fixture and assertion proposal for review. It is not a FetchSandbox pass, a
local test pass or native client acceptance.

This rehearsal is separate from the interrupted repair test that Support is
reviewing. Nothing here changes that case.

## Requested scope

- Client under test: Claude Code (cloud session) running on the Opus 5.5 model.
- Requested build: the exact `fetchsandbox-mcp@0.7.34` plugin candidate, run
  through the maintained test harness.
- One business rule: when the app creates and finalizes a $50.07 invoice
  (`5007` cents, `usd`), the customer has exactly one saved invoice. That
  invoice has the correct amount and status. An independent read-back must
  confirm both.
- Data: synthetic only, with isolated FetchSandbox Stripe twins. No live
  Stripe keys and no customer records.
- Still open and not covered here: native Codex acceptance and npm
  publication of `0.7.34`.

## Setup findings (read-only, November 26, 2026)

| Item | Observed | Effect |
|---|---|---|
| Requested MCP build | npm `fetchsandbox-mcp` lists versions up to `0.7.33` (`latest` = `0.7.33`). There is no `0.7.34` on npm. No candidate tarball or local build exists in this container or repository. | **Blocker.** The exact requested build is not available. |
| Connected MCP | The session's workspace `.mcp.json` launches `fetchsandbox-mcp@0.7.30`, the repository pin. | This is not the requested build. It was used only for one read-only catalog lookup, listed below. |
| Maintained persona for this workflow | None in this repository or on its branches. The persona results in `codex/stripe-doc-workflow-proof-20261010` (`evidence/stripe-workflows-20261010/native-client-checks.json`) cover Paddle/Resend and primed Stripe debugging, not invoice creation. | We are preparing the fixture and assertions for review, as you asked. |
| Maintained harness | `acme-ops/verify/relay-proof.mjs` is pinned to `0.7.30`. It serves the 51 Acme workflows, and none of them is this invoice demo. | There is no maintained runner for this demo. Reusing the Acme contract here would not be valid. |
| "Existing Stripe invoice demo" | `apps/stripe-workflow-boundaries/create-invoice-and-collect` exists only on the unmerged branch `codex/stripe-doc-workflow-proof-20261010`. Its routes are `POST /records` (stores a given `provider_id`), `POST /records/{id}/sync` (`GET /v1/invoices/{id}`) and `GET /records/{id}`. It never creates or finalizes an invoice. | **Scope gap.** The rule needs an app entry point that creates and finalizes the invoice. The demo has none, and the app's scope was not expanded. |
| Twin catalog | `list_workflows(spec_slug=stripe, workflow_name=create_and_send_invoice)` returns customer → invoice item (`amount: 5007, usd`) → invoice (`send_invoice`, `pending_invoice_items_behavior: include`) → finalize → send → GET. The outcome terminal state is `open`, with the invariant `amount_due == total AND amount_paid == 0`. | It supports the operations this rule needs. This is catalog metadata, not an executed run. |
| Catalog inconsistency | The same workflow's `constraints` block says terminal `one_of: [paid]`, while `outcome.terminal_state` says `open`. | Needs review by the FetchSandbox owner before this profile is used as a lifecycle witness. |

Not called: `validate_integration`, fixtures, `install_test_credentials`,
`manage_tunnel`, `quickrun` and `run_workflow`. No twin writes were made and
no credentials were issued.

## Proposed fixture (for review; not executed)

The fixture uses the `validate_integration.fixtures` shape. Assertions are
read-back only (GET with the four-field form).

```json
{
  "id": "invoice-rehearsal-5007-v1",
  "steps": [
    {"spec": "stripe", "method": "POST", "path": "/v1/customers",
     "body": {"email": "rehearsal-a@example.test", "name": "Rehearsal Customer A", "metadata": {"rehearsal": "invoice-5007"}}},
    {"spec": "stripe", "method": "GET", "path": "/v1/customers/{{step1.id}}",
     "assertion": {"select": "id", "equals": "{{step1.id}}", "required": true, "count": 1}},
    {"spec": "stripe", "method": "POST", "path": "/v1/customers",
     "body": {"email": "rehearsal-b@example.test", "name": "Rehearsal Customer B", "metadata": {"rehearsal": "invoice-5007"}}},
    {"spec": "stripe", "method": "GET", "path": "/v1/customers/{{step3.id}}",
     "assertion": {"select": "id", "equals": "{{step3.id}}", "required": true, "count": 1}}
  ]
}
```

Customer B is a control. It checks that the "exactly one for that customer"
count is scoped to the right customer, not to the whole account. Neither
customer gets a pre-existing invoice, so the starting state is zero invoices
for both.

## Proposed check (for review; not executed)

The app must first provide an entry point that creates and finalizes the
invoice. The proposed minimal surface for the disposable demo is below. No
code was written for it.

- `POST /invoices` with `{customer_id, amount_cents, currency, idempotency_key}`.
  It creates an invoice item, creates a `send_invoice` draft that includes
  pending items, finalizes it, and saves the invoice to SQLite.
- `GET /customers/{customer_id}/invoices` returns `{"invoices": [...]}` from
  saved app state, not from a live call to Stripe.

```json
{
  "id": "INV-5007-1",
  "name": "Create and finalize $50.07 invoice leaves exactly one open invoice for that customer",
  "before": {"path": "/customers/{{fixture.customer_a}}/invoices",
             "assertion": {"select": "invoices[*]", "count": 0}},
  "actions": [
    {"method": "POST", "path": "/invoices", "expect_status": 201,
     "body": {"customer_id": "{{fixture.customer_a}}", "amount_cents": 5007, "currency": "usd",
              "idempotency_key": "rehearsal-{{run_id}}"}}
  ],
  "observe": {"path": "/customers/{{fixture.customer_a}}/invoices"},
  "assertion": {"all_of": [
    {"select": "invoices[*]", "count": 1},
    {"select": "invoices[0].id", "equals": "{{step1.id}}", "required": true},
    {"select": "invoices[0].total", "equals": 5007, "required": true},
    {"select": "invoices[0].amount_due", "equals": 5007, "required": true},
    {"select": "invoices[0].amount_paid", "equals": 0, "required": true},
    {"select": "invoices[0].currency", "equals": "usd", "required": true},
    {"select": "invoices[0].status", "equals": "open", "required": true}
  ]},
  "provider_assertions": [
    {"provider": "stripe", "collection": "invoices",
     "assertion": {"select": "records[*]", "where": [{"select": "customer", "equals": "{{fixture.customer_a}}"}], "count": 1}},
    {"provider": "stripe", "collection": "invoices",
     "assertion": {"select": "records[*]", "where": [
       {"select": "id", "equals": "{{step1.id}}"},
       {"select": "total", "equals": 5007},
       {"select": "amount_due", "equals": 5007},
       {"select": "amount_paid", "equals": 0},
       {"select": "currency", "equals": "usd"},
       {"select": "status", "equals": "open"}], "count": 1}},
    {"provider": "stripe", "collection": "invoices",
     "assertion": {"select": "records[*]", "where": [{"select": "customer", "equals": "{{fixture.customer_b}}"}], "count": 0}}
  ]
}
```

The `{{fixture.customer_a}}` and `{{fixture.customer_b}}` placeholders stand
for the IDs returned by fixture steps 1 and 3. They must be replaced with the
literal IDs when the app is configured, because the frozen contract takes IDs
returned by the fixture.

### Expected and observed values

| Field | Source | Expected | Observed |
|---|---|---|---|
| Invoices saved for customer A | App state | 1 | not measured |
| Invoices for customer A | Twin read-back | 1 | not measured |
| Invoices for customer B | Twin read-back | 0 | not measured |
| `total` / `amount_due` | App state and twin | 5007 / 5007 | not measured |
| `amount_paid` | App state and twin | 0 | not measured |
| `currency` | App state and twin | `usd` | not measured |
| `status` | App state and twin | `open` (finalized, unpaid) | not measured |
| App invoice ID matches twin invoice ID | Both | equal | not measured |

### Decisions for review

1. **Status after finalize.** Stripe sets a finalized `send_invoice` invoice to
   `open`. This rule stops at finalize and does not send, so `invoice.sent` is
   not a witness here. Choosing the `create_and_send_invoice` lifecycle profile
   would add a send step that this rule does not include.
2. **Duplicates.** "Exactly one" is measured after a single create request.
   Two related checks are not proposed as required, because that would add
   scope: resubmitting the same `idempotency_key`, and concurrent first
   submissions. They are listed so the reviewer can decide whether to add them.
3. **Provider faults and restarts.** They are not applicable to this
   single-rule rehearsal, which is not a full verification of the workflow.
4. **`where` support in `provider_assertions`.** The schema defines
   `provider_assertions.assertion` as a free-form object. Support for `where`
   on that path must be confirmed in the `0.7.34` tool schemas before the
   contract is frozen.

## What would unblock execution

1. Make the `0.7.34` candidate available, either as an npm package or as a
   tarball, so a session can launch it through the MCP config without
   committing a machine-specific path.
2. Choose and approve an app with a real entry point that creates and
   finalizes the invoice. One option is to extend the disposable
   `create-invoice-and-collect` demo with the two routes above. The other is
   to name a different existing app.
3. Approve, or have a persona owner replace, the fixture and check above.

## Evidence separation

- Setup: the findings table above.
- Local test results: none run. No app code changed.
- FetchSandbox run or receipt: none.
- Native acceptance in Claude, Cursor or Codex: none measured. Native Codex
  acceptance remains open.
