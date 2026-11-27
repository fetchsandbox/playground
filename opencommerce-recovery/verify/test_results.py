"""Public result-reader controls using synthetic parser-only records.

These tests do not execute the app, PostgreSQL, Docker, provider traffic or a
private FetchSandbox verifier. The runner is the single result-integrity owner.
"""
from contextlib import redirect_stdout
from copy import deepcopy
import io
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

VERIFY = Path(__file__).resolve().parent


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


RUNNER = load_module("opencommerce_parser_controls_runner", VERIFY / "run.py")


def records(*, include_control=False):
    """Synthetic result-envelope fixture, never an application proof receipt."""
    contract = {"schema_version": 1, "workflow": "parser-only-shopper-message",
                "scope": "Synthetic parser-only controls; no application execution",
                "sdk": "@agent-cards/commerce-sdk@0.18.5",
                "cases": [{"id": "duplicate", "expected": "One correct message"},
                          {"id": "distinct", "expected": "A second valid event remains deliverable"}],
                "control_cases": ["duplicate", "distinct"],
                "control_failures": {"suppress_after_first": ["distinct"]},
                "broken_required_failures": ["duplicate"],
                "limits": ["Synthetic records only"]}
    manifest = {"schema_version": 1, "run_id": "parser-only-run-001",
                "contract_sha256": RUNNER.digest(RUNNER.canonical(contract)),
                "assertion_implementation_sha256": hashlib.sha256((VERIFY / "run.py").read_bytes()).hexdigest(),
                "source_revision": "a" * 40,
                "source_sha256": {"src/delivery.mjs": "b" * 64,
                                  "src/delivery-naive.mjs": "c" * 64,
                                  "src/build-delivery.mjs": "d" * 64},
                "started_at": "2026-11-27T10:00:00+00:00",
                "finished_at": "2026-11-27T10:01:00+00:00",
                "legs": []}
    receipts = {}
    labels = ["healthy", "broken", "repaired"]
    if include_control:
        labels.append("suppress_after_first")
    for index, label in enumerate(labels):
        image = "sha256:" + str(index + 1) * 64
        required_failures = contract["control_failures"].get(
            label, contract["broken_required_failures"] if label == "broken" else [])
        delivery = "delivery-naive.mjs" if label == "broken" else "delivery.mjs"
        manifest["legs"].append({"label": label, "image_id": image,
                                  "case_ids": ["duplicate", "distinct"],
                                  "required_failures": list(required_failures)})
        cases = []
        for name in ("duplicate", "distinct"):
            held = name not in required_failures
            routes = [{"event_id": "evt_" + manifest["run_id"] + "_" + name, "shopper_id": "shopper-a",
                       "thread_id": "thread-a", "text": "Synthetic parser fixture"}]
            if not held:
                routes.append(dict(routes[0]))
            cases.append({"name": name, "held": held, "expected": "Synthetic parser-only expectation",
                          "observed": {"state": {"inbox": 1, "outbox_pending": 0,
                                                   "messages": len(routes), "attempts": len(routes),
                                                   "routes": routes,
                                                   "observation": {
                                                       "run_id": manifest["run_id"], "leg": label,
                                                       "database_container": "synthetic-parser-database",
                                                       "observed_at": f"2026-11-27T10:00:{index * 10 + 5:02d}+00:00",
                                                       "method": "synthetic_fixture_no_query",
                                                   }}}})
        receipts[label] = {"schema_version": 1, "workflow": contract["workflow"], "leg": label,
                           "scope": contract["scope"], "sdk": contract["sdk"],
                           **{key: manifest[key] for key in ("run_id", "contract_sha256",
                              "assertion_implementation_sha256", "source_revision", "source_sha256")},
                           "available": True, "exit_code": 1 if required_failures else 0,
                           "started_at": f"2026-11-27T10:00:{index * 10 + 1:02d}+00:00",
                           "finished_at": f"2026-11-27T10:00:{index * 10 + 9:02d}+00:00",
                           "cases": cases,
                           "cleanup": {"containers_remaining": False, "networks_remaining": False},
                           "runtime": {"mode": "sandbox-fixture-only", "app_image_id": image,
                                       "internal_network": True, "host_mounts": [], "published_ports": {},
                                       "cap_drop": ["ALL"], "security_opt": ["no-new-privileges"],
                                       "readonly_root": True, "memory": 268435456, "pids_limit": 80,
                                       "nanocpus": 1000000000, "no_provider_credentials": True,
                                       "postgres_image_id": "sha256:" + "c" * 64,
                                       "postgres_version": "parser-only PostgreSQL fixture",
                                       "delivery_build": {
                                           "delivery_source": delivery,
                                           "control": label if label in contract["control_failures"] else "none",
                                           "source_sha256": manifest["source_sha256"]["src/" + delivery],
                                           "transformer_sha256": manifest["source_sha256"]["src/build-delivery.mjs"],
                                       }}}
    return receipts, contract, manifest


class ResultControls(unittest.TestCase):
    def assert_inconclusive(self, mutate):
        receipts, contract, manifest = records()
        mutate(receipts, contract, manifest)
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("inconclusive", 2), result)
        self.assertTrue(result["issues"], result)

    def test_synthetic_valid_shape_is_admitted(self):
        result = RUNNER.local_result(*records())
        self.assertEqual((result["state"], result["exit_code"]), ("passed", 0), result)
        self.assertEqual(result["issues"], [])

    def test_missing_empty_duplicate_or_unknown_case_is_inconclusive(self):
        changes = {
            "missing": lambda r, c, m: r["repaired"]["cases"].pop(),
            "empty": lambda r, c, m: r["repaired"].update(cases=[]),
            "same_count_duplicate": lambda r, c, m: r["repaired"]["cases"].__setitem__(1, deepcopy(r["repaired"]["cases"][0])),
            "unknown": lambda r, c, m: r["repaired"]["cases"][0].update(name="unknown"),
        }
        for name, change in changes.items():
            with self.subTest(control=name):
                self.assert_inconclusive(change)

    def test_empty_or_duplicate_contract_is_inconclusive(self):
        def change(receipts, contract, manifest, empty):
            contract["cases"] = [] if empty else [contract["cases"][0], deepcopy(contract["cases"][0])]
            manifest["contract_sha256"] = RUNNER.digest(RUNNER.canonical(contract))
            for receipt in receipts.values():
                receipt["contract_sha256"] = manifest["contract_sha256"]
        for empty in (False, True):
            with self.subTest(empty=empty):
                self.assert_inconclusive(lambda r, c, m: change(r, c, m, empty))

    def test_non_boolean_held_is_inconclusive(self):
        for value in ("true", 1, None):
            with self.subTest(value=value):
                self.assert_inconclusive(lambda r, c, m: r["repaired"]["cases"][0].update(held=value))

    def test_invalid_status_types_are_inconclusive(self):
        for field, value in (("exit_code", True), ("exit_code", "0"), ("available", "true"), ("available", False)):
            with self.subTest(field=field, value=value):
                self.assert_inconclusive(lambda r, c, m: r["repaired"].update({field: value}))

    def test_missing_or_leftover_cleanup_is_inconclusive(self):
        for change in (lambda r, c, m: r["repaired"].pop("cleanup"),
                       lambda r, c, m: r["repaired"].update(cleanup=None),
                       lambda r, c, m: r["repaired"]["cleanup"].update(containers_remaining=True),
                       lambda r, c, m: r["repaired"]["cleanup"].update(networks_remaining=True),
                       lambda r, c, m: r["repaired"]["cleanup"].update(containers_remaining="false"),
                       lambda r, c, m: r["repaired"]["cleanup"].update(containers_remaining=0)):
            with self.subTest(change=change):
                self.assert_inconclusive(change)

    def test_setup_or_controller_error_is_inconclusive(self):
        self.assert_inconclusive(lambda r, c, m: r["repaired"].update(exit_code=2, error_class="TimeoutExpired"))

    def test_stale_identity_or_artifact_is_inconclusive(self):
        fields = ("run_id", "source_revision", "source_sha256", "contract_sha256", "assertion_implementation_sha256")
        for field in fields:
            with self.subTest(field=field):
                self.assert_inconclusive(lambda r, c, m: r["repaired"].update({field: "stale"}))
        self.assert_inconclusive(lambda r, c, m: r["repaired"].update(leg="healthy"))
        self.assert_inconclusive(lambda r, c, m: r["repaired"].update(workflow="different-workflow"))
        self.assert_inconclusive(lambda r, c, m: r["repaired"]["runtime"].update(app_image_id="stale"))

    def test_source_manifest_must_be_a_nonempty_hash_mapping(self):
        def change(receipts, contract, manifest, value):
            manifest["source_sha256"] = value
            for receipt in receipts.values():
                receipt["source_sha256"] = value
        for value in ({}, "not-a-file-hash-mapping", ["not-a-mapping"]):
            with self.subTest(value=value):
                self.assert_inconclusive(lambda r, c, m: change(r, c, m, value))

    def test_missing_invalid_or_stale_timestamps_are_inconclusive(self):
        for change in (lambda r, c, m: r["repaired"].pop("finished_at"),
                       lambda r, c, m: r["repaired"].update(finished_at="not a timestamp"),
                       lambda r, c, m: r["repaired"].update(started_at="2026-11-26T10:00:00+00:00"),
                       lambda r, c, m: r["repaired"].update(finished_at="2026-11-28T10:00:00+00:00"),
                       lambda r, c, m: r["repaired"].update(finished_at="2026-11-27T10:00:20+00:00")):
            with self.subTest(change=change):
                self.assert_inconclusive(change)

    def test_missing_or_malformed_observation_is_inconclusive(self):
        for change in (lambda r, c, m: r["repaired"]["cases"][0].pop("observed"),
                       lambda r, c, m: r["repaired"]["cases"][0].update(observed={}),
                       lambda r, c, m: r["repaired"]["cases"][0]["observed"].update(state=None),
                       lambda r, c, m: r["repaired"]["cases"][0]["observed"]["state"].pop("routes")):
            with self.subTest(change=change):
                self.assert_inconclusive(change)

    def test_missing_stale_or_foreign_observation_origin_is_inconclusive(self):
        self.assert_inconclusive(
            lambda r, c, m: r["repaired"]["cases"][0]["observed"]["state"].pop("observation"))
        for field, value in (("run_id", "prior-run"), ("leg", "healthy"),
                             ("observed_at", "2026-11-26T10:00:25+00:00"),
                             ("observed_at", "2026-11-27T10:00:30+00:00")):
            with self.subTest(field=field, value=value):
                self.assert_inconclusive(lambda r, c, m:
                    r["repaired"]["cases"][0]["observed"]["state"]["observation"].update({field: value}))

    def test_after_restart_observation_shape_uses_same_integrity_owner(self):
        receipts, contract, manifest = records()
        observed = receipts["repaired"]["cases"][0]["observed"]
        observed["after"] = observed.pop("state")
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("passed", 0), result)

    def test_missing_leg_or_duplicate_manifest_leg_is_inconclusive(self):
        self.assert_inconclusive(lambda r, c, m: r.pop("broken"))
        self.assert_inconclusive(lambda r, c, m: m["legs"].append(deepcopy(m["legs"][0])))

    def test_omitting_broken_from_manifest_and_receipts_is_inconclusive(self):
        def change(receipts, contract, manifest):
            receipts.pop("broken")
            manifest["legs"] = [leg for leg in manifest["legs"] if leg["label"] != "broken"]
        self.assert_inconclusive(change)

    def test_shrinking_declared_and_observed_cases_together_is_inconclusive(self):
        def change(receipts, contract, manifest):
            manifest["legs"][2]["case_ids"] = ["duplicate"]
            receipts["repaired"]["cases"] = receipts["repaired"]["cases"][:1]
        self.assert_inconclusive(change)

    def test_erasing_required_failures_is_inconclusive(self):
        self.assert_inconclusive(lambda r, c, m: m["legs"][1].update(required_failures=[]))

    def test_wrong_delivery_source_or_hash_is_inconclusive(self):
        for field, value in (("delivery_source", "delivery-naive.mjs"),
                             ("source_sha256", "e" * 64),
                             ("transformer_sha256", "f" * 64)):
            with self.subTest(field=field):
                self.assert_inconclusive(
                    lambda r, c, m: r["repaired"]["runtime"]["delivery_build"].update({field: value}))

    def test_wrong_control_build_identity_is_inconclusive(self):
        for control in ("none", "wrong_recipient"):
            with self.subTest(control=control):
                receipts, contract, manifest = records(include_control=True)
                receipts["suppress_after_first"]["runtime"]["delivery_build"]["control"] = control
                result = RUNNER.local_result(receipts, contract, manifest)
                self.assertEqual((result["state"], result["exit_code"]), ("inconclusive", 2), result)
        self.assert_inconclusive(
            lambda r, c, m: r["repaired"]["runtime"]["delivery_build"].update(control="suppress_after_first"))

    def test_synthetic_scoped_suppression_result_is_admitted(self):
        result = RUNNER.local_result(*records(include_control=True))
        self.assertEqual((result["state"], result["exit_code"]), ("passed", 0), result)
        self.assertEqual(result["controls_executed"], ["suppress_after_first"])
        self.assertEqual(result["controls_not_executed"], [])

    def test_scoped_control_inventory_cannot_be_shrunk(self):
        receipts, contract, manifest = records(include_control=True)
        manifest["legs"][-1]["case_ids"] = ["distinct"]
        receipts["suppress_after_first"]["cases"] = receipts["suppress_after_first"]["cases"][1:]
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("inconclusive", 2), result)

    def test_scoped_required_failure_cannot_be_erased(self):
        receipts, contract, manifest = records(include_control=True)
        manifest["legs"][-1]["required_failures"] = []
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("inconclusive", 2), result)

    def test_suppression_failing_both_cases_is_matrix_failure(self):
        receipts, contract, manifest = records(include_control=True)
        receipts["suppress_after_first"]["cases"][0]["held"] = False
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("failed", 1), result)
        self.assertIn("suppress_after_first:control_outcomes_differ", result["issues"])

    def test_exit_and_case_disagreement_is_inconclusive(self):
        self.assert_inconclusive(lambda r, c, m: r["broken"].update(exit_code=0))
        self.assert_inconclusive(lambda r, c, m: r["repaired"].update(exit_code=1))

    def test_expected_negative_missing_is_measured_matrix_failure(self):
        receipts, contract, manifest = records()
        # Complete measurements, but the expected defect was not detected.
        receipts["broken"]["cases"][0]["held"] = True
        receipts["broken"]["exit_code"] = 0
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("failed", 1), result)

    def test_unrelated_negative_does_not_satisfy_named_control(self):
        receipts, contract, manifest = records()
        receipts["broken"]["cases"][0]["held"] = True
        receipts["broken"]["cases"][1]["held"] = False
        result = RUNNER.local_result(receipts, contract, manifest)
        self.assertEqual((result["state"], result["exit_code"]), ("failed", 1), result)


class ProducerControls(unittest.TestCase):
    """Actual Run.execute control flow, with process/DB boundaries replaced.

    This is controller failure handling, not application correctness evidence.
    No Docker or PostgreSQL process is started by these tests.
    """
    def execute_control(self, case_ids, *, start_error=None, case_error=None,
                        cleanup_error=None, leftover=False):
        with tempfile.TemporaryDirectory() as directory:
            run = RUNNER.Run("producer-only", "synthetic-image", Path(directory) / "leg", case_ids=case_ids)

            def start():
                if start_error is not None:
                    raise start_error
                run.receipt["available"] = True

            def case(name):
                if case_error is not None and name == case_ids[-1]:
                    raise case_error
                return {"name": name, "held": True, "observed": {
                    "state": {"inbox": 0, "outbox_pending": 0, "messages": 0, "attempts": 0, "routes": []}}}

            def cleanup():
                if cleanup_error is not None:
                    raise cleanup_error
                run.receipt["cleanup"] = {"containers_remaining": leftover, "networks_remaining": False}

            with patch.object(run, "start", side_effect=start), \
                 patch.object(run, "case", side_effect=case) as case_call, \
                 patch.object(run, "cleanup", side_effect=cleanup) as cleanup_call, \
                 redirect_stdout(io.StringIO()):
                result = run.execute()
            saved = json.loads((run.out / "receipt.json").read_text())
            self.assertEqual(saved, result)
            self.assertIn("finished_at", saved)
            cleanup_call.assert_called_once_with()
            return saved, case_call.call_count

    def test_empty_execution_saves_terminal_exit_two(self):
        saved, calls = self.execute_control([])
        self.assertEqual((saved["exit_code"], calls), (2, 0))
        self.assertEqual(saved["cases"], [])

    def test_setup_failure_saves_terminal_exit_two(self):
        saved, calls = self.execute_control(["first"], start_error=RuntimeError("synthetic unavailable database"))
        self.assertEqual((saved["exit_code"], calls), (2, 0))
        self.assertIs(saved["available"], False)
        self.assertEqual(saved["error_class"], "RuntimeError")

    def test_controller_timeout_keeps_partial_cases_and_exit_two(self):
        saved, calls = self.execute_control(["first", "second"],
            case_error=subprocess.TimeoutExpired(["synthetic-observer"], timeout=0.1))
        self.assertEqual((saved["exit_code"], calls), (2, 2))
        self.assertEqual([case["name"] for case in saved["cases"]], ["first"])
        self.assertEqual(saved["error_class"], "TimeoutExpired")

    def test_cleanup_leftover_cannot_keep_passing_execution_exit(self):
        saved, _ = self.execute_control(["first"], leftover=True)
        self.assertEqual(saved["execution_exit_code"], 0)
        self.assertEqual(saved["exit_code"], 2)
        self.assertIs(saved["cleanup"]["containers_remaining"], True)
        self.assertEqual(len(saved["cases"]), 1)

    def test_cleanup_exception_still_saves_terminal_exit_two(self):
        saved, _ = self.execute_control(["first"], cleanup_error=RuntimeError("synthetic cleanup failure"))
        self.assertEqual(saved["execution_exit_code"], 0)
        self.assertEqual(saved["exit_code"], 2)
        self.assertEqual(saved["cleanup_error_class"], "RuntimeError")
        self.assertEqual(saved["cleanup"], {"containers_remaining": None, "networks_remaining": None})
        self.assertEqual(len(saved["cases"]), 1)


class PublicReaderControls(unittest.TestCase):
    def write_evidence(self, root):
        receipts, contract, manifest = records()
        for name, value in (("manifest.json", manifest), ("contract.json", contract)):
            (root / name).write_text(json.dumps(value))
        for label, value in receipts.items():
            (root / label).mkdir()
            (root / label / "receipt.json").write_text(json.dumps(value))

    def invoke(self, root):
        return subprocess.run([sys.executable, str(VERIFY / "check-evidence.py"), "--evidence", str(root)],
                              capture_output=True, text=True, timeout=15)

    def test_reader_import_is_safe(self):
        module = load_module("opencommerce_reader_import_control", VERIFY / "check-evidence.py")
        self.assertTrue(callable(module.main))

    def test_public_reader_runs_in_fresh_process_without_engine(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.write_evidence(root)
            result = self.invoke(root)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            saved = json.loads((root / "fresh-process-readback.json").read_text())
            self.assertEqual(saved["state"], "passed")
            self.assertIs(saved["comparison_engine_executed"], False)
            self.assertEqual(set(saved["receipt_sha256"]), {"healthy", "broken", "repaired"})

    def test_missing_or_malformed_receipt_remains_inconclusive(self):
        for corruption in ("missing", "malformed"):
            with self.subTest(corruption=corruption), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                self.write_evidence(root)
                target = root / "repaired" / "receipt.json"
                if corruption == "missing":
                    target.unlink()
                else:
                    target.write_text("{truncated")
                result = self.invoke(root)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                saved = json.loads((root / "fresh-process-readback.json").read_text())
                self.assertEqual((saved["state"], saved["exit_code"]), ("inconclusive", 2))

    def test_manifest_label_cannot_select_parent_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.write_evidence(root)
            path = root / "manifest.json"
            manifest = json.loads(path.read_text())
            manifest["legs"][0]["label"] = "../outside"
            path.write_text(json.dumps(manifest))
            result = self.invoke(root)
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
