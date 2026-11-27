#!/usr/bin/env python3
"""Read saved local results without requiring the private FetchSandbox engine.

The public path checks result integrity through the scenario runner's owner. It
neither reruns the application nor authenticates operator-editable evidence.
The optional private path retains the maintained engine's comparison controls.
"""
import argparse
from copy import deepcopy
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys


def load_runner():
    path = Path(__file__).with_name("run.py")
    spec = importlib.util.spec_from_file_location("opencommerce_result_reader_runner", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def read_json(path):
    raw = path.read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def public_readback(root, runner):
    manifest, manifest_hash = read_json(root / "manifest.json")
    contract, contract_hash = read_json(root / "contract.json")
    receipts, hashes = {}, {}
    # These checks protect file selection. The runner owns result validation.
    for leg in manifest["legs"]:
        label = leg["label"]
        if not isinstance(label, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", label):
            raise ValueError("invalid leg path")
        if label in receipts:
            raise ValueError("duplicate leg path")
        receipts[label], hashes[label] = read_json(root / label / "receipt.json")
    result = runner.local_result(receipts, contract, manifest)
    return {
        **result,
        "mode": "public",
        "scope": "Fresh-process local result integrity only; no new application execution or authenticated attestation",
        "comparison_engine_executed": False,
        "run_id": manifest.get("run_id"),
        "manifest_file_sha256": manifest_hash,
        "contract_file_sha256": contract_hash,
        "receipt_sha256": hashes,
    }


def private_readback(root, engine):
    sys.path[:0] = [str(engine), str(engine / "backend")]
    from verification_factory.comparison import compare_control_receipts

    receipts = {leg: read_json(root / leg / "receipt.json")[0]
                for leg in ("healthy", "broken", "repaired")}
    contract = read_json(root / "contract.json")[0]
    expected = frozenset(c["id"] for c in contract["cases"])

    def compare(values):
        return compare_control_receipts(values["healthy"], values["broken"], values["repaired"],
                                        expected_cases=expected, scope=contract["scope"])

    controls = []

    def check(name, result):
        controls.append({"name": name, "passed": bool(result)})
        if not result:
            raise AssertionError(name)

    check("fresh_process_original_evidence_admitted", compare(receipts)["gate"]["green_allowed"] is True)

    def reject(name, change):
        values = deepcopy(receipts)
        change(values)
        check(name, compare(values)["gate"]["green_allowed"] is False)

    reject("missing_case_refused", lambda r: r["repaired"]["cases"].pop())
    reject("contract_change_refused", lambda r: r["repaired"].update(contract_sha256="changed"))
    reject("observer_change_refused", lambda r: r["repaired"].update(assertion_implementation_sha256="changed"))
    reject("setup_exit_not_pass", lambda r: r["repaired"].update(exit_code=2))
    reject("cleanup_not_confirmed", lambda r: r["repaired"].pop("cleanup"))
    reject("external_network_refused", lambda r: r["repaired"]["runtime"].update(internal_network=False))
    reject("host_mount_refused", lambda r: r["repaired"]["runtime"].update(host_mounts=[{"Type": "bind", "Source": "/host"}]))
    reject("published_port_refused", lambda r: r["repaired"]["runtime"].update(published_ports={"8080/tcp": [{}]}))
    reject("non_boolean_case_refused", lambda r: r["repaired"]["cases"][0].update(held="true"))
    reject("inconsistent_exit_refused", lambda r: r["broken"].update(exit_code=0))
    return {
        "mode": "private_engine",
        "state": "passed",
        "exit_code": 0,
        "issues": [],
        "scope": "Fresh-process private comparison and rejection controls; not cryptographic attestation",
        "comparison_engine_executed": True,
        "controls": controls,
        "receipt_sha256": {leg: read_json(root / leg / "receipt.json")[1] for leg in receipts},
        "proof_gate_sha256": hashlib.sha256((engine / "backend/app/flows/proof_gate.py").read_bytes()).hexdigest(),
        "comparison_implementation_sha256": hashlib.sha256((engine / "verification_factory/comparison.py").read_bytes()).hexdigest(),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--engine-root", help="Optional maintained private comparison; never required for public readback")
    args = parser.parse_args(argv)
    root = Path(args.evidence).resolve()
    mode = "private_engine" if args.engine_root else "public"
    runner = None
    try:
        runner = load_runner()
        result = (private_readback(root, Path(args.engine_root).resolve()) if args.engine_root
                  else public_readback(root, runner))
    except Exception as error:
        # Do not print arbitrary JSON payloads, paths, environment or credentials.
        result = {"mode": mode, "state": "inconclusive", "exit_code": 2,
                  "issues": ["evidence_readback_unavailable:" + type(error).__name__],
                  "comparison_engine_executed": None if args.engine_root else False,
                  "comparison_engine_requested": bool(args.engine_root),
                  "scope": "Evidence unavailable; no application or comparison acceptance"}
    try:
        if runner is None:
            runner = load_runner()
        runner.save(root / "fresh-process-readback.json", result)
    except Exception as error:
        result = {**result, "state": "inconclusive", "exit_code": 2,
                  "issues": [*result.get("issues", []), "readback_save_unavailable:" + type(error).__name__]}
    print(json.dumps(result, indent=2))
    return result["exit_code"]


if __name__ == "__main__":
    raise SystemExit(main())
