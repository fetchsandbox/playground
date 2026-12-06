# FetchSandbox for n8n

**Run Lead Intake Rehearsal** checks whether a lead workflow leaves one HubSpot
deal and one Slack alert when the lead is new, repeated, or retried after a lost
HubSpot response. The node uses the same hosted demo and decision logic as the
[built-in-node workflow](https://github.com/fetchsandbox/playground/tree/main/apps/n8n/lead-intake-rehearsal).

Run it once per workflow execution using the built-in test leads. Incoming item
values stay in n8n. The run uses isolated HubSpot and Slack test environments.
You need an n8n installation with access to fetchsandbox.com. The action needs
no FetchSandbox, HubSpot, or Slack account or credentials. Shared capacity may
temporarily limit how many rehearsals can start.

## Install the self-hosted beta

Once the beta is available on npm, run `npm install n8n-nodes-fetchsandbox@beta`
in the n8n user’s `~/.n8n/nodes` directory and restart n8n.

## Build and install from source

From this directory, with Node.js 24 and npm 11.15 or later:

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm pack
```

In a standard self-hosted install, place the tarball somewhere the n8n process
can access. From the n8n user's data directory, install the package in the
`nodes` directory.

```sh
mkdir -p ~/.n8n/nodes
cd ~/.n8n/nodes
npm install /absolute/path/to/n8n-nodes-fetchsandbox-0.1.2.tgz
```

Restart n8n. Add a **Manual Trigger**, search for **FetchSandbox**, and select
**Run Lead Intake Rehearsal**. You can also import
[the bundled-demo workflow JSON](https://github.com/fetchsandbox/playground/blob/main/integrations/n8n/test/lead-intake-workflow.json) after the node
is installed. Execute the workflow and open the `receipt_url` from the node
output. The output also includes the overall `verdict` and each recorded
check. A recorded receipt may be inconclusive if the broader contract is
still open. A run that stops before generating a receipt appears as a node
error.

This operation runs the fixed lead-intake rehearsal. Live HubSpot or Slack
operations require their own integration path.
This beta is for self-hosted n8n. n8n Cloud discovery requires n8n verification
and has not been tested with this package.

## Configurable replay candidate

The candidate also exposes **Plan My Workflow**, **Read Rehearsal Job**,
**Configure Reviewed Check**, and **Run Configured Check**. These use the account
credential stored by n8n and the existing application-verification API.

1. Import or create a disposable copy of your workflow and publish it on the
   test n8n instance. The supported lead-intake shape has one enabled POST
   Webhook with a fixed path, a stable submission ID, and a protected read-only
   endpoint for looking up that ID. Set up the copy so its CRM and messaging
   writes go to the FetchSandbox twins.
2. In a separate manual workflow, select your **FetchSandbox API** credential
   and open **Test Workflow → Connect**. Choose **By ID** and enter the ID from
   the test workflow's editor URL. Pass one input item from an upstream step
   with `session_id`, `webhook_replay`, and `n8n_workflow` as described below.
   The node derives the webhook path from the published definition and sends
   only the connection binding to FetchSandbox. Use **Check Connection** to
   confirm registration.
3. Enter one **Invariant** in **Plan My Workflow**. For example, “If the same
   submission arrives twice, create one deal and send one alert.” The node
   sends the workflow ID and rule.
4. Read the plan with **Read Rehearsal Job**, then approve its exact version
   in **Configure Reviewed Check**.
5. Run the configured check once the test connection passes preflight. Open the
   receipt returned by **Read Rehearsal Job**.

### Prepare the connection input

- **`session_id`** comes from the existing authenticated integration setup.
  For this example, send `{"app_base_url":"https://your-test-host.example","providers":["hubspot","slack"],"environment_scope":"owner"}`
  to `POST /api/mcp/validate_integration` on a FetchSandbox backend that
  supports configurable replay. Use the same FetchSandbox account as the n8n
  credential. The URL is the reachable test origin for the workflow and
  observation adapter.
- **`n8n_workflow`** is the published definition with the same ID. The node
  reads only `id`, `active`, and the webhook node's type, enabled state, and
  parameters. Keep credentials and embedded secrets out of the upstream item.
  For a custom ingress, supply an explicit `trigger_path` in the binding and
  omit the export.
- **`webhook_replay`** describes what the test can observe. The protected
  observation endpoint below answers `GET /state/<submission-ID>` with an
  empty `records` array before processing and one matching `submission_id`
  afterward.

```json
{
  "app_version": "lead-intake-test",
  "observation_path": "/state",
  "submission_field": "request_id",
  "sample": { "company": "Rehearsal lead" },
  "effects": [
    { "id": "deal", "label": "CRM deal", "provider": "hubspot",
      "collection": "deals", "selector": "properties.dealname", "baseline_count": 1 },
    { "id": "alert", "label": "Team alert", "provider": "slack",
      "collection": "messages", "selector": "text", "correlation": "contains", "baseline_count": 1 }
  ]
}
```

This example correlates a deal whose name equals the test submission ID and an
alert that contains the ID. Match these selectors to your workflow. After
approval, use `provider_bindings` and `secret_handoff_url` from **Configure
Reviewed Check**. Open the handoff signed in as the owner. Store its temporary
twin credentials and verifier token in the test environment's secret store,
then use the binding URLs and send `X-Flow-Run-Id` on twin requests. The test
webhook and read-back endpoint must accept the verifier token as
`Authorization: Bearer <FETCHSANDBOX_VERIFIER_TOKEN>`. Run **Run Configured
Check** to check setup and start the rehearsal if preflight passes.
An incomplete broader review still limits what the receipt can establish. The
configurable node requires a FetchSandbox account credential in n8n. Real
HubSpot and Slack keys are unnecessary for this rehearsal.

Use **Read Rehearsal Job** to retrieve an exact job after planning or execution.
Review the proposed checks and enter their digest in **Reviewed Contract Version**.
The server checks the reviewed contract digest before configuring an attempt.
Execution first checks readiness and returns a blocker when setup is incomplete.

The fixed demo still runs without an account credential. The configurable
candidate requires a backend that supports replay authoring. A reviewed version
is saved in the FetchSandbox account for the same test target. Use **Prepare Saved
Rerun** and configure the saved version to reuse the contract without planning.
A changed connection requires a fresh review.
Unregistered workflows prompt for setup. n8n Cloud acceptance remains separate.

The local backend candidate also accepts an optional
`"missing_input": { "field": "company", "reject_status": 422 }` in the
connection binding. The field must be present in the valid sample and different
from its submission ID. After reconnecting with this profile, enter a rule
that calls for rejecting a lead missing that field and saving none of the
configured effects. The approved check keeps the submission ID for read-back,
omits the field, and measures the rejection and saved state. This extends the
local candidate. The deployed duplicate-replay backend does not accept this
profile yet.

To rehearse CRM failures in the local candidate, add
`"provider_write": { "effect_id": "deal", "auth_reject_status": 502 }`
to the connection binding. Use the ID of your HubSpot Deal effect and the
failure status your webhook should return if the twin denies the write.
Reconnect, then describe one rule and review the proposed check:

- **Lost CRM reply** checks that the workflow finds the original Deal and
  does not create another after the first request timed out.
- **Rate limit** checks for a 429 followed by one successful retry on the
  same request after the twin's Retry-After interval.
- **Write permission denied** checks for a 403 on the Deal write, your
  webhook's configured failure status, and zero saved effects or retries.

These scenarios use the connected HubSpot twin. Slack and other configured
effects are checked separately against the selected workflow's binding.
