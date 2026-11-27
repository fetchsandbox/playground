# Commerce SDK shopper-message recovery reference

Local integration reference owned by FetchSandbox engineering, with Raj as demo
owner. This is a proposed Agentcard/OpenCommerce pilot, not a customer endorsement
or a reported defect in their SDK. No live purchases, cards, charges or external
customer messages are available in this application.

## Business purpose

A shopper should receive the correct purchase update once even when a webhook is
redelivered, multiple application servers receive it, or a server stops during
delivery. A successful webhook acknowledgment must not silently discard work.

The application uses the unmodified published `@agent-cards/commerce-sdk@0.18.5`
`agentcardWebhook` handler for signature verification, parsing, expiry filtering
and per-process deduplication. The SDK's documented cross-server responsibility
belongs to the integrating application. It does not supply this demo's inbox,
outbox, recipient bindings or downstream idempotency.

There are no LLM agents in this first slice. Two actual Node application workers
receive signed synthetic purchase-message events. PostgreSQL stores the inbox
and outbox. A separate captured-message HTTP sink has its own database/role. The
external controller reads database state directly; candidate success claims never
set a verdict. These roles are processes, not advertised agent counts.

## Delivery rule and repair

`src/delivery-naive.mjs` is an intentionally defective reference implementation:
it acknowledges a volatile callback and relies on process-local SDK memory.
`src/delivery.mjs` atomically records the event and pending notification, rejects
conflicting event identities, and drains the outbox with PostgreSQL row locks.
The sink deduplicates stable notification IDs. That last requirement is explicit:
an outbox alone cannot promise exactly one visible message from an arbitrary
email/chat API if a successful send's response is lost.

Configured shopper/provider-user/thread bindings are synthetic administrative
fixtures. They are not live Agentcard identity or OAuth acceptance. Expired and
badly signed messages produce no notification. Test event bodies are derived
from the pinned public contract, not captured live-provider payloads.

## First replay

**Community replay hold, November 27:** the pinned SDK's installed `LICENSE`
limits installation and execution to using Agentcard's services under terms
accepted at signup. Permission for general standalone synthetic reuse has not
been established. The repository's MIT license does not extend to that SDK.
The commands below document the measured setup; they are not an invitation to
install or run it without applicable permission. This hold does not change the
recorded local outcomes. An SDK-independent entry point would need fresh proof.

Requires **Git, Python 3 and a running disposable local Docker daemon**. Node 22,
PostgreSQL and the locked npm dependencies run inside the images. You do not need
host Node/npm, a FetchSandbox account, a private checkout or provider credentials
at runtime for this replay. That technical property does not establish dependency
usage rights. Builds download public container images and npm packages.

Choose your own local development Docker context before running this block. The
runner accepts a local Unix socket; it refuses a remote TCP host. Do not select a
daemon running a production application. From a new terminal:

```sh
git clone --branch codex/oss-failure-cases-20261127 --single-branch https://github.com/fetchsandbox/playground.git
cd playground/opencommerce-recovery
export DOCKER_HOST="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
PROOF_DIR="$(mktemp -d)/run"
docker build -t fs-opencommerce:fixed --build-arg DELIVERY=delivery.mjs .
docker build -t fs-opencommerce:broken --build-arg DELIVERY=delivery-naive.mjs .
python3 verify/run.py --out "$PROOF_DIR" \
  --fixed-image fs-opencommerce:fixed --broken-image fs-opencommerce:broken \
  --allow-local-demo-host
python3 verify/check-evidence.py --evidence "$PROOF_DIR"
```

This command selects the review candidate containing the November 27 checks.
It is a single-case prototype; a broader release and native-agent acceptance are
pending. If you already cloned the repository, select that branch before starting
at `cd playground/opencommerce-recovery`.
Each invocation chooses a fresh output path. The last command reads the saved
local results in a fresh process. Expect healthy and repaired to pass all 15
checks, and the deliberately defective reference to fail eight. Those `FAIL`
lines are expected controls; overall exit 0 means this declared comparison passed.
Exit 2 means setup or evidence could not be established. Your results are saved
under `$PROOF_DIR`; inspect `local-result.json` and each leg's `receipt.json`.
`comparison.json` records the optional private comparison as not executed and is
not the local result. The four additional false-fix controls are below.

The controller creates a private internal
network and disposable PostgreSQL, sink, observer and application containers for
each leg, then removes only those resources. Application containers have no host
mounts, published ports, production secrets or provider API client. Runtime uses
a read-only root, dropped capabilities, no-new-privileges and resource limits.
Builds download pinned npm dependencies; this is a maintainer-built reference,
not a certification of isolation against hostile PRs. Images/cache remain for
reproduction and can be removed separately by their recorded IDs.

### Development checks

To change the application locally, install Node 22/npm and run these from
`opencommerce-recovery`:

```sh
npm ci --ignore-scripts
npm run check
npm test
python3 -m unittest discover -s verify -p 'test_*.py'
```

The three SDK tests exercise the pinned handler. The Python tests exercise result
handling and controller error paths with synthetic records. Neither command runs
the PostgreSQL application matrix above.

## Checks and proof interpretation

[The frozen contract](verify/contract.json) names every scenario and limitation.
The same controller, contract and SDK run against healthy, deliberately defective
and repaired artifacts. The optional maintainer comparison imports the existing
FetchSandbox `verification_factory.comparison` and `app.flows.proof_gate`; the
private product engine is not copied into this public example. Receipts record actual image IDs, source revision,
assertion/contract hashes, observed database effects, crash status and cleanup.

Without `--engine-root`, exit 0 means the ordinary application matrix completed
with every healthy/repaired check passing and the named broken checks failing.
Exit 1 means observed business checks or an expected negative control did not
meet this matrix. Exit 2 means setup/controller, observation, evidence or cleanup
could not be established. The emitted
`comparison.json` explicitly says the FetchSandbox comparison was not executed.
With an authorized maintainer engine checkout, add `--engine-root /path/to/sandbox`
to execute that existing gate. That mode also requires local exit 0; it then
returns 0 if the scoped comparison passed, or 2 for a rejected comparison.
Local business/control failures still return 1. Individual
leg receipts distinguish observed behavior failure (1) from setup failure (2).
Never count missing cases or interrupted execution as passing. `manifest.json`
binds the local run, source files, image IDs and check inventory;
`local-result.json` records the local matrix result. The public result reader
checks inventory and origin through the same runner; it does not regrade the
database or create a hosted verification receipt.

### Qualify the delivery assertions

The existing case includes sequential replay across two workers and a second
legitimate event to the same shopper/thread. Successful delivery checks compare
every saved event ID, shopper, thread and text, and require no pending outbox work.
The controlled images below also demonstrate that doing nothing, sending the
wrong message, or suppressing subsequent events cannot satisfy those checks.
They reuse the fixed source through an explicit build-time substitution; the
source/output/transformer hashes are recorded inside each image.

```sh
for control in no_op wrong_recipient wrong_text suppress_after_first; do
  docker build -t "fs-opencommerce:$control" --build-arg "CONTROL=$control" .
done
python3 verify/run.py --out /tmp/opencommerce-qualified-unique \
  --fixed-image fs-opencommerce:fixed --broken-image fs-opencommerce:broken \
  --control-image no_op=fs-opencommerce:no_op \
  --control-image wrong_recipient=fs-opencommerce:wrong_recipient \
  --control-image wrong_text=fs-opencommerce:wrong_text \
  --control-image suppress_after_first=fs-opencommerce:suppress_after_first \
  --allow-local-demo-host
python3 verify/check-evidence.py --evidence /tmp/opencommerce-qualified-unique
```

Healthy, broken and repaired legs execute the full frozen contract. Each extra
control executes the two sequential checks declared in `control_cases`.
`suppress_after_first` must preserve replay deduplication while failing the second
distinct event. The other three controls must fail both checks. These deliberate
failures qualify the assertions; they are not defects attributed to the SDK.
Omitting the optional control images does not qualify them.

The [November 27 local qualification](evidence/2026-11-27-oss-qualification/summary.json)
records two separate executions, including a fresh source snapshot. Both used
the same application/controller/contract bytes and produced the same check
outcomes. This is a single Node/PostgreSQL fixture, not multi-runtime or
native-agent acceptance. See [contribution guidance](../CONTRIBUTING.md) for
sanitized reports; an unqualified report remains a report until reproduced.

### Bring a failure from your own workflow

Start with the existing [bug report form](../.github/ISSUE_TEMPLATE/bug_report.yml).
Name the action, the expected saved effect, what actually happened, and how you
currently detect it. A sanitized walkthrough is enough to report a problem;
a runnable regression is a later step. Leave credentials and customer data out.

To adapt the technique, identify your trigger and event identity, then independently
read the effect in your app's real test database or receiving service. Run the
same check against a known incorrect implementation and the intended behavior.
This reference runner is specific to this SDK route, schema and message sink;
swapping its image arguments does not adapt an arbitrary application. New cases
should use their application's existing tests, with reviewed scope and evidence.
Reported, reproduced and qualified are separate states, and maintainer review is
required before a contributed case is described as qualified.

Read the [saved results](evidence/RESULTS.md) before interpreting a receipt.
Public fresh-process readback needs no account or private engine. Maintainers
with the private engine checkout can separately exercise the existing private
comparison and malformed-evidence controls:

```sh
python3 verify/check-evidence.py --evidence /tmp/opencommerce-proof-unique \
  --engine-root /path/to/verification-factory/sandbox
```

These local JSON records are editable operator evidence, not cryptographically
authenticated attestations. Receipt-shape rejection does not establish resistance
to an operator who rewrites the observations and hashes together.

## Telemetry and access boundary

The inbox/outbox, sink attempts and controller receipts are local business
lifecycle evidence, not a second FetchSandbox analytics service. They contain
synthetic identifiers only. No real account attribution is claimed. The webhook
caller is signature-verified under a synthetic secret; a payload shopper is not
the authenticated FetchSandbox caller. Failure bodies and private credentials
are not published as usage records. Production API/MCP exposure would require
the existing [usage telemetry contract](https://github.com/rnagulapalle/sandbox/blob/main/docs/development/usage-telemetry.md),
including account/provider attribution, redaction, durable failures and replay.

## What this does not establish

No Agentcard sandbox/API connection, real inbox delivery, merchant purchase,
charge, settlement, approval/price-change correctness, automatic PR check,
deployment, or native-agent acceptance is implied. Connect FetchSandbox through
the [maintained MCP setup](https://fetchsandbox.com/mcp) for supported production
verification paths. This local adapter does not register a new Agentcard provider
or automatically create a hosted receipt. Adding a cloud receipt or native-agent
run must use the existing runner and disposable credential lifecycle; unsupported
provider setup must remain visible.

## Primary integration contracts

- [SDK quickstart and sandbox boundary](https://docs.agentcard.com/commerce-sdk/quickstart)
- [Webhook signatures, retry and process-local deduplication](https://docs.agentcard.com/api-reference/commerce-sdk/webhook-handler)
- [Listener restart/cursor behavior](https://docs.agentcard.com/api-reference/commerce-sdk/listen)

The SDK remains proprietary under its published license; it is installed as a
dependency and is not copied into this repository. Its installed `LICENSE`
contains service-use, redistribution and competing-product restrictions. Public
package download and the demo's MIT license do not establish permission for
standalone synthetic use. That permission is unresolved for this community
preview. Demo source and docs do not authorize accepting provider terms, creating
credentials or using live payments.
