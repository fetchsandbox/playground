# n8n lead intake rehearsal

A sales operations team receives an enquiry, records a HubSpot deal, and alerts
Slack. This example rehearses the part that gets messy when a submission repeats
or HubSpot saves the deal but its reply goes missing.

## Run the example

1. Download [workflow.json](workflow.json).
2. In an existing n8n workspace, use **Import from file**.
3. Click **Execute workflow** and open the link returned by **Open the
   FetchSandbox receipt**.

The workflow uses only built-in n8n nodes. It needs an n8n workspace and access
to the FetchSandbox demo endpoint. The rehearsal requires no FetchSandbox,
HubSpot, or Slack account, and no credential setup in n8n. It runs when clicked.
Keep it inactive unless you intentionally change how it is triggered.

## What it checks

| Check | Input and expected saved effects |
|---|---|
| `baseline` | A fresh enquiry creates one HubSpot deal and one Slack alert. |
| `replay` | Resending the same enquiry preserves the original deal and alert. |
| `crm_response_loss` | The deal is accepted before the reply is withheld. The workflow finds the original deal before alerting Slack once. |

The Manual Trigger starts a fixed rehearsal. The Code node decides whether to
create, look up, stop or notify, and the HTTP Request nodes carry those decisions
to FetchSandbox. The demo scope permits only an isolated deal and alert for each
fixture. The verifier independently reads the HubSpot and Slack test records.
The endpoint enforces shared capacity and issues a short-lived run credential
automatically.

Sales operations owns the onboarding policy for a real workflow. Before
adapting this example for live traffic, define the authorized CRM tenant, Slack
channel, and operator escalation policy. This export sends no live HubSpot
or Slack requests. The measured contract covers three scenarios. It gives no
guarantee about live vendor delivery, overlapping runs, or restart recovery.

The source is MIT-licensed under the repository license. Rebuild the export with:

```sh
node build.mjs https://fetchsandbox.com workflow.json
```

## Recorded runs

The production export was imported and executed on Dec 3, 2026 Pacific.
Both runs recorded 3 passed, 0 failed, and 0 unmeasured declared checks.
The receipts retain an overall inconclusive verdict while the broader
contract review is open.

- [n8n Cloud receipt](https://fetchsandbox.com/runs/1838090ba2?flow=vr_e3bd1d2e331d4ade8adcbf89f60fb559)
- [Self-hosted n8n 3.4.3 receipt](https://fetchsandbox.com/runs/6cb9d90b7a?flow=vr_78a79fe8b3894fb189bab4ad8ed8c8d1)

The measured export has SHA-256
`32cae8c2d462f3d0eca1671628f64b361dced5c792a9dfee6aa63e949d276043`.
