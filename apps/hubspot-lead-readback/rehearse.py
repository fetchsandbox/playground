"""Submit one frozen application contract to production FetchSandbox."""
import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import threading
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import parse_qs, urlsplit

from app import CONTACTS, FIELDS, ThreadingHTTPServer, Workflow, adapter

ORIGIN = "https://fetchsandbox.com"
VERIFY = "/api/mcp/validate_integration"
HERE = Path(__file__).resolve().parent
TUNNEL = """
const {runManageTunnel} = await import(process.argv[1]);
const lease = await runManageTunnel({action:'open',port:Number(process.argv[2]),ttl_seconds:600});
console.log(JSON.stringify({origin:lease.app_base_url}));
try { await new Promise(resolve => process.stdin.once('end',resolve).resume()); }
finally { await runManageTunnel({action:'close'}); }
"""


def api(method, route, key, payload=None):
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json",
               "User-Agent": "fetchsandbox-crm-readback/1"}
    data = json.dumps(payload).encode() if payload is not None else None
    try:
        with urlopen(Request(ORIGIN + route, data=data, headers=headers, method=method), timeout=35) as response:
            return json.load(response)
    except HTTPError as error:
        detail = json.load(error).get("detail") if error.headers.get_content_type() == "application/json" else None
        raise RuntimeError(f"{method} {route}: HTTP {error.code} {detail if isinstance(detail,str) else ''}") from None


def matching(select, expected):
    return {"select": select, "equals": expected, "required": True}


def contract(version):
    checks = []
    for check, lead, source, label, stage, status in (
        ("baseline", "crm-readback-valid", "website", "CRM create is read back before downstream work",
         "verified", 201),
        ("reject", "crm-readback-rejected", "legacy_import", "Rejected CRM payload leaves no contact or downstream work",
         "crm_rejected", 422),
    ):
        valid = source == "website"
        expected = {"email": lead + "@example.test", "firstname": "Morgan", "lastname": "Example",
                    "company": "Reference Workshop", "jobtitle": "Operations Lead"}
        written = [{"select": "properties.email", "equals": expected["email"]}]
        provider_counts = {"select": "records[*]", "required": True, "count": int(valid), "where": written}
        checks.append({
            "id": check, "name": label,
            "actions": [{"method": "POST", "path": "/lead/" + lead,
                         "body": {**expected, "source": source}, "expect_status": status}],
            "before": {"path": "/evidence/" + lead,
                       "assertion": {"select": "records[*]", "required": True, "count": 0}},
            "observe": {"path": "/evidence/" + lead},
            "assertion": {"select": "records[*]", "required": True, "count": 1, "where": [
                matching("id", lead), matching("classification", "sales" if valid else "import"),
                matching("stage", stage), matching("provider_status", 201 if valid else 400),
                matching("downstream_count", int(valid)),
                matching("contact_id", "{{step1.contact_id}}" if valid else None),
            ]},
            "provider_assertions": [{"provider": "hubspot", "collection": "contacts",
                "assertion": {"all_of": [
                    provider_counts,
                    {**provider_counts, "where": [
                        {"select": "id", "equals": "{{step1.contact_id}}"},
                        *[{"select": "properties." + field, "equals": expected[field]} for field in FIELDS],
                    ]},
                ]} if valid else provider_counts}],
        })
    return {
        "app_version": version, "disposable_test_app": True, "require_verifier_token": True, "checks": checks,
        "scope_review": [{"check_id": c["id"], "classification": "in_scope", "reason": c["name"],
                          "evidence": ["app.py: Workflow.accept and Workflow.observe"]} for c in checks],
        "coverage_review": [
            {"dimension": dim, "relevance": "relevant", "reason": reason, "rule_ids": ids}
            for dim, reason, ids in (
                ("baseline", "Drive one healthy submission through the real intake.", ["baseline"]),
                ("schema_and_value_boundaries", "CRM rejects the legacy job_title mapping.", ["reject"]),
                ("partial_effects_and_recovery", "Bounded refusal path prevents downstream work.", ["reject"]),
                ("reconciliation", "Check stored CRM fields and SQLite outbox after the write.", ["baseline", "reject"]),
            )
        ],
    }


def save(directory, name, data):
    (directory / name).write_text(json.dumps(data, indent=2) + "\n")


def verify_stored_provider_traffic(receipt_url):
    receipt = urlsplit(receipt_url)
    run_id = parse_qs(receipt.query)["flow"][0]
    sandbox = receipt.path.rsplit("/", 1)[-1]
    request = Request(ORIGIN + f"/api/snapshots/{sandbox}/{run_id}?summary=true",
                      headers={"User-Agent": "fetchsandbox-crm-readback/1"})
    with urlopen(request, timeout=15) as response:
        stored = json.load(response)["workflow_result"]["receipt_verification"]
    trace = stored["execution_diagnostics"]["trace"]
    provider = [item for item in trace if item.get("kind") == "provider_request" and item.get("role") == "hubspot"]
    creates = [row for row in provider if row["method"] == "POST" and row["operation"] == CONTACTS]
    valid, rejected = sorted(creates, key=lambda row: row["at"])
    contact_id = valid["response_payload"]["id"]
    reads = [row for row in provider if row["method"] == "GET" and row["operation"] == CONTACTS + "/" + contact_id]
    matched = len(reads) == 1 and reads[0]["http_status"] == 200
    requested = valid["request_payload"]["properties"]
    matched = matched and all(reads[0]["response_payload"]["properties"].get(field) == requested[field] for field in FIELDS)
    if (valid["http_status"] != 201 or rejected["http_status"] != 400
            or "job_title" not in rejected["request_payload"]["properties"] or not matched
            or any(not row.get("at") for row in [valid, *reads, rejected])):
        raise ValueError("Stored HubSpot traffic does not prove two creates (201, 400) and one exact read-back")
    return {"create_statuses": [201, 400], "matched_by_id": contact_id,
            "fields_matched_by_provider_get": list(FIELDS),
            "provider_timestamps": [valid["at"], reads[0]["at"], rejected["at"]]}

def run(module, output, key, version):
    output.mkdir(exist_ok=False, parents=True)
    with TemporaryDirectory(prefix="crm-readback-") as temp, ThreadingHTTPServer(
            ("127.0.0.1", 0), adapter(None), bind_and_activate=True) as server:
        tunnel = subprocess.Popen(
            ["node", "--input-type=module", "-e", TUNNEL, str(module.resolve()), str(server.server_port)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        thread = None
        identity = None
        execute_requested = False
        try:
            line = tunnel.stdout.readline()
            if not line:
                raise RuntimeError("Managed relay could not open")
            start = api("POST", VERIFY, key, {"app_base_url": json.loads(line)["origin"],
                                              "providers": ["hubspot"], "environment_scope": "owner"})
            frozen = api("POST", VERIFY, key, {"session_id": start["session_id"], "suite": "application_workflow_v1",
                                              "application_config": contract(version)})
            identity = {"session_id": start["session_id"], "run_id": frozen["run_id"]}
            save(output, "identity.json", identity)
            creds = api("POST", "/api/mcp/native_handoff/{session_id}/{run_id}".format(**identity), key)
            secrets = {item["name"]: item["value"] for item in creds["secrets"]}
            base = start["legs"]["hubspot"]["base_url"]
            server.RequestHandlerClass = adapter(Workflow(str(Path(temp) / "state.sqlite3"), base,
                secrets["HUBSPOT_API_KEY"], secrets["FETCHSANDBOX_VERIFIER_TOKEN"], identity["run_id"]))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            ready = api("POST", VERIFY, key, {**identity, "preflight": True})
            save(output, "preflight.json", {k: ready[k] for k in ("ready", "status", "blocker", "observations")})
            if not ready["ready"]:
                raise RuntimeError("Preflight blocked: " + str(ready["blocker"]))
            execute_requested = True
            job = api("POST", VERIFY, key, {**identity, "execute": True, "async_job": True})
            save(output, "job.json", job)
            for _ in range(90):
                polled = api("GET", "/api/mcp/jobs/" + job["job_id"], key)
                if polled["status"] != "running":
                    break
                time.sleep(2)
            else:
                raise RuntimeError("Still running. Retrieve the same job without resubmitting.")
            result = api("POST", VERIFY, key, identity)
            receipt = result.get("receipt_url")
            if receipt and receipt.startswith("/runs/"):
                receipt = ORIGIN + receipt
            summary = {"app_revision": version, **identity, "receipt_url": receipt,
                       "verdict": result.get("verdict"), "checks": result.get("checks"),
                       "declared_checks_complete": result.get("declared_checks_complete"),
                       "limitations": result.get("limitations")}
            save(output, "result.json", summary)
            if receipt and result.get("declared_checks_complete"):
                summary["stored_provider_traffic"] = verify_stored_provider_traffic(receipt)
                save(output, "result.json", summary)
            print(json.dumps(summary, indent=2))
            return 0 if (receipt and result.get("declared_checks_complete")
                         and [item["status"] for item in result["checks"]] == ["held", "held"]) else 1
        finally:
            if identity and not execute_requested:
                api("POST", VERIFY, key, {**identity, "cancel": True})
            if thread:
                server.shutdown()
                thread.join(timeout=5)
            tunnel.stdin.close()
            try:
                tunnel.wait(timeout=16)
            except subprocess.TimeoutExpired:
                tunnel.terminate()
                tunnel.wait(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--mcp-package", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    git = lambda *values: subprocess.check_output(["git", "-C", str(HERE), *values], text=True).strip()
    if git("status", "--porcelain", "--", "app.py", "rehearse.py"):
        parser.error("Commit app.py and rehearse.py before attaching a source revision to the receipt")
    src = git("rev-parse", "HEAD")
    raise SystemExit(run(args.mcp_package / "dist/tools/manage_tunnel.js", args.evidence,
                         os.environ["FETCHSANDBOX_API_KEY"], src))
