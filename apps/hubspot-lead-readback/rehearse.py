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


def example(lead, source="website"):
    return {"email": lead + "@example.test", "firstname": "Morgan", "lastname": "Example",
            "company": "Reference Workshop", "jobtitle": "Operations Lead", "source": source}


def action(lead, body, status, **extra):
    return {"method": "POST", "path": "/lead/" + lead, "body": body,
            "expect_status": status, **extra}


def checked(lead, key, label, actions, provider_status=None, stage=None, count=0, fault=None):
    empty = {"select": "records[*]", "required": True, "count": 0}
    valid = stage == "verified"
    predicates = [matching("id", lead), matching("stage", stage),
                  matching("provider_status", provider_status),
                  matching("downstream_count", int(valid)),
                  matching("contact_id", "{{step1.contact_id}}" if valid else None)]
    if stage is not None:
        predicates.append(matching("classification", "import" if key == "reject" else "sales"))
    by_email = {"select": "records[*]", "required": True, "count": count,
                "where": [{"select": "properties.email", "equals": actions[0]["body"]["email"]}]}
    assertion = by_email
    if valid:
        assertion = {"all_of": [by_email, {**by_email, "where": [
            {"select": "id", "equals": "{{step1.contact_id}}"},
            *[{"select": "properties." + field, "equals": actions[0]["body"][field]} for field in FIELDS],
        ]}]}
    check = {"id": key, "name": label, "actions": actions,
             "before": {"path": "/evidence/" + lead, "assertion": empty},
             "observe": {"path": "/evidence/" + lead},
             "assertion": {"select": "records[*]", "required": True, "count": 1, "where": predicates}
                          if stage else empty,
             "provider_assertions": [{"provider": "hubspot", "collection": "contacts", "assertion": assertion}]}
    if fault:
        check["fault"] = {"provider": "hubspot", "scenario": fault}
    return check


def contract(version):
    good, bad, invalid, replay, conflict, scope, throttled = (
        "crm-readback-" + suffix for suffix in ("valid", "rejected", "invalid", "replay", "conflict", "scope", "throttle"))
    malformed = example(invalid)
    del malformed["company"]
    checks = [
        checked(good, "baseline", "CRM create is read back before downstream work",
                [action(good, example(good), 201)], 201, "verified", 1),
        checked(bad, "reject", "Rejected CRM payload leaves no contact or downstream work",
                [action(bad, example(bad, "legacy_import"), 422)], 400, "crm_rejected"),
        checked(invalid, "invalid_input", "Missing required input makes no CRM write",
                [action(invalid, malformed, 400)]),
        checked(replay, "same_lead_replay", "Same lead submitted twice creates one contact and one queue item",
                [action(replay, example(replay), 201), action(replay, example(replay), 409)], 201, "verified", 1),
        checked(conflict, "crm_duplicate", "Existing CRM email is not written again or queued",
                [action(conflict, example(good), 422)], 409, "crm_rejected", 1),
        checked(scope, "crm_scope_denied", "Missing CRM write scope leaves no contact or queue item",
                [action(scope, example(scope), 422)], 403, "crm_rejected", fault="scope_denied"),
        checked(throttled, "crm_rate_limited", "CRM rate limit holds work without an automatic retry",
                [action(throttled, example(throttled), 422)], 429, "crm_rejected", fault="rate_limited"),
    ]
    return {
        "app_version": version, "disposable_test_app": True, "require_verifier_token": True, "checks": checks,
        "scope_review": [{"check_id": c["id"], "classification": "in_scope", "reason": c["name"],
                          "evidence": ["app.py: Workflow.accept and Workflow.observe"]} for c in checks],
        "coverage_review": [
            {"dimension": dim, "relevance": "relevant", "reason": reason, "rule_ids": ids}
            for dim, reason, ids in (
                ("baseline", "Drive ordinary lead submission.", ["baseline"]),
                ("schema_and_value_boundaries", "Check app rejection and provider rejection.", ["invalid_input", "reject"]),
                ("duplicate_replay", "Exercise app lead ID and provider email guards.", ["same_lead_replay", "crm_duplicate"]),
                ("provider_auth_and_scopes", "Exercise missing provider write scope.", ["crm_scope_denied"]),
                ("rate_limit_server_error_timeout", "Measure permanent rate-limit hold only.", ["crm_rate_limited"]),
                ("reconciliation", "Compare CRM fields and SQLite state.", ["baseline", "reject"]),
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
    # The receipt includes both fault witnesses and the underlying HTTP archive.
    # Count the archived request IDs once and independently match both witnesses.
    provider = [item for item in trace if item.get("kind") == "provider_request"
                and item.get("role") == "hubspot" and item.get("case") == "provider_traffic"]
    if any(not item.get("request_id") for item in provider) or len({item["request_id"] for item in provider}) != len(provider):
        raise ValueError("Missing or repeated HubSpot request identities in stored archive")
    creates = [row for row in provider if row["method"] == "POST" and row["operation"] == CONTACTS]
    expected_statuses = [201, 400, 201, 409, 403, 429]
    creates.sort(key=lambda row: row["at"])
    if [row["http_status"] for row in creates] != expected_statuses:
        raise ValueError("Unexpected HubSpot create sequence in stored receipt")
    for case, original in zip(("crm_scope_denied", "crm_rate_limited"), creates[-2:]):
        witnesses = [row for row in trace if row.get("case") == case and row.get("kind") == "provider_request"]
        if len(witnesses) != 1 or any(
                witnesses[0].get(field) != original.get(field)
                for field in ("at", "role", "method", "http_status", "operation", "request_payload")):
            raise ValueError("Stored provider fault witness did not match the original archived request")
    if "job_title" not in creates[1]["request_payload"]["properties"]:
        raise ValueError("Legacy mapping was not observed in the rejected payload")
    saved = []
    reads = [row for row in provider if row["method"] == "GET"]
    for created in (creates[0], creates[2]):
        contact_id = created["response_payload"]["id"]
        matching_reads = [row for row in reads if row["operation"] == CONTACTS + "/" + contact_id]
        if len(matching_reads) != 1:
            raise ValueError("Expected exactly one read-back per successful create")
        read = matching_reads[0]
        requested = created["request_payload"]["properties"]
        if read["http_status"] != 200 or any(
                read["response_payload"]["properties"].get(field) != requested[field] for field in FIELDS):
            raise ValueError("Stored GET did not match the original write")
        saved.append({"id":contact_id, "read_at":read["at"]})
    if len(reads) != 2:
        raise ValueError("Unexpected CRM reads")
    return {"create_statuses":expected_statuses, "readbacks":saved, "fields_matched_by_provider_get":list(FIELDS),
            "provider_timestamps":[row["at"] for row in creates]}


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
                         and len(result["checks"]) == len(contract(version)["checks"])
                         and all(item["status"] == "held" for item in result["checks"])) else 1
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
