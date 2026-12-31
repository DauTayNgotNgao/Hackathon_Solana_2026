"""Kiểm tra CLI đọc đúng dữ liệu và bằng chứng từ snapshot đã xuất."""

import csv
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import duckdb
from solders.pubkey import Pubkey

from demo.query_risk import query_program_risk

PROGRAM_A = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"
PROGRAM_B = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR"
OUTSIDE = str(Pubkey.from_bytes(bytes([10]) * 32))


class TestQueryRisk(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.local_dir = Path(temp.name) / "local"
        self.data_dir = self.local_dir / "data"

    def run_module(self, module, *args, expected_exit=0):
        proc = subprocess.run(
            [sys.executable, "-m", module, *args],
            cwd=Path(__file__).resolve().parents[1],
            env=dict(os.environ, LOCAL_DIR=str(self.local_dir), PYTHONIOENCODING="utf-8"),
            capture_output=True, encoding="utf-8", timeout=30,
        )
        self.assertEqual(proc.returncode, expected_exit, proc.stderr or proc.stdout)
        return proc.stdout

    def build_snapshot(self):
        self.run_module("demo.load_demo_fixture")
        self.run_module("demo.step5_report")

    def test_version_is_numeric_two_not_boolean(self):
        self.build_snapshot()
        path = self.data_dir / "program_risk.json"
        original = path.read_bytes()
        for token in ("true", "false", "null", '"2"', "0", "1", None, "2", "2.0", "2e0"):
            with self.subTest(version=token):
                valid = token in ("2", "2.0", "2e0")
                prefix = f'"version":{token},'.encode() if token else b""
                path.write_bytes(original.replace(b'"version":2,', prefix, 1))
                result = json.loads(self.run_module("demo.query_risk", PROGRAM_A,
                                                    expected_exit=0 if valid else 3))
                self.assertEqual(result["assessment_status"], "assessed" if valid else "invalid_snapshot")

    def test_preserve_zero_null_and_reason_order(self):
        self.build_snapshot()
        path = self.data_dir / "program_risk.json"
        payload = json.loads(path.read_text(encoding="utf-8"))
        payload["programs"][PROGRAM_A]["impact"]["v_direct"] = 0
        reasons = ["missing_value", "needs_verification"]
        payload["programs"][PROGRAM_B]["missing_reasons"] = reasons
        path.write_text(json.dumps(payload), encoding="utf-8")
        self.assertEqual(query_program_risk(PROGRAM_A, data_dir=self.data_dir)["impact"]["v_direct"], 0)
        incomplete = query_program_risk(PROGRAM_B, data_dir=self.data_dir)
        self.assertIsNone(incomplete["impact"]["v_direct"])
        self.assertEqual(incomplete["missing_reasons"], reasons)

    def test_cli_and_shared_function_agree_with_fixture_csv(self):
        self.build_snapshot()
        with (self.data_dir / "risk_scores.csv").open(encoding="utf-8-sig", newline="") as stream:
            rows = {row["target"]: row for row in csv.DictReader(stream)}
        before = {path.name: path.stat().st_mtime_ns for path in self.data_dir.iterdir()}
        for program_id, status, reasons in (
            (PROGRAM_A, "assessed", []), (PROGRAM_B, "insufficient_data", ["missing_value"]),
        ):
            with self.subTest(program_id=program_id):
                result = json.loads(self.run_module("demo.query_risk", program_id))
                self.assertEqual(result, query_program_risk(program_id, data_dir=self.data_dir))
                self.assertEqual((result["program_id"], result["assessment_status"], result["missing_reasons"]),
                                 (program_id, status, reasons))
                row = rows[program_id]
                self.assertEqual((result["authority_type"], result["key"], result["tier"]),
                                 (row["authority_type"], row["key"], row["tier"]))
                self.assertEqual(result["control"]["structure"], row["structure"])
                v = row["v_direct"]
                self.assertEqual(result["impact"]["v_direct"], float(v) if v else None)
                self.assertEqual(result["impact"]["v_status"], row["v_status"])
                c = result["control"]
                self.assertEqual((c["m"], c["n"], c["time_lock_seconds"], c["q_keys"]), (3, 5, 86_400, 3))
                self.assertFalse(c["pq_signer"])
                self.assertEqual(result["evidence"]["source"], "fixture")
                self.assertTrue(result["evidence"]["programdata_observed"])
                snap = result["snapshot"]
                self.assertEqual((snap["snapshot_id"], snap["slot"], snap["captured_at"]),
                                 ("upgrade-fixture-v1", 424_242, "2026-12-12T00:00:00"))
        self.assertEqual(before, {path.name: path.stat().st_mtime_ns for path in self.data_dir.iterdir()})

    def test_cli_matches_exported_program_by_exact_id(self):
        self.build_snapshot()
        with duckdb.connect(str(self.data_dir / "demo.duckdb")) as con:
            con.execute("update keys set key_type = 'wallet', threshold = null, "
                        "n_members = null, time_lock_s = null")
        self.run_module("demo.step5_report")

        payload = json.loads((self.data_dir / "program_risk.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["version"], 2)
        self.assertEqual(set(payload["programs"]), {PROGRAM_A, PROGRAM_B})
        record = payload["programs"][PROGRAM_A]
        self.assertEqual((record["assessment_status"], record["impact"]["v_direct"], record["tier"]),
                         ("assessed", 5_000_000, "Đỏ"))
        self.assertEqual((record["control"]["m"], record["control"]["q_keys"], record["control"]["delay_s"]),
                         (None, 1, 0))
        result = json.loads(self.run_module("demo.query_risk", PROGRAM_A))
        self.assertEqual(result, {**record, "program_id": PROGRAM_A, "snapshot": payload["snapshot"]})

        other = PROGRAM_A.replace("J", "j", 1)
        self.assertNotEqual(other, PROGRAM_A)
        outside = json.loads(self.run_module("demo.query_risk", other))
        self.assertEqual((outside["program_id"], outside["assessment_status"]), (other, "not_found"))

    def test_invalid_id_missing_snapshot_and_outside_program(self):
        invalid = json.loads(self.run_module("demo.query_risk", "not-a-program", expected_exit=2))
        missing = json.loads(self.run_module("demo.query_risk", PROGRAM_A, expected_exit=3))
        self.assertEqual((invalid["assessment_status"], invalid["program_id"]), ("invalid_input", None))
        self.assertEqual((missing["assessment_status"], missing["snapshot"]), ("missing_snapshot", None))
        self.assertFalse(self.local_dir.exists())

        self.build_snapshot()
        outside = json.loads(self.run_module("demo.query_risk", OUTSIDE))
        self.assertEqual((outside["assessment_status"], outside["key"]), ("not_found", None))
        self.assertEqual(outside["snapshot"]["slot"], 424_242)

    def test_revoked_requires_a_matching_observed_programdata_row(self):
        self.build_snapshot()
        with duckdb.connect(str(self.data_dir / "demo.duckdb")) as con:
            con.execute("""
                update programdata set upgrade_authority = null
                where programdata = (select programdata from programs where program_id = ?)
            """, [PROGRAM_B])
            con.execute("""
                delete from programdata where programdata = (select programdata from programs where program_id = ?)
            """, [PROGRAM_A])
            con.execute("insert into programs (program_id, programdata) values (?, 'extra-pd')", [OUTSIDE])
            con.execute("insert into programdata values ('extra-pd', 42, ?, now())", [PROGRAM_A])

        # Thay đổi DuckDB không sửa được bằng chứng của lần báo cáo trước.
        old = query_program_risk(PROGRAM_B, data_dir=self.data_dir)
        self.assertEqual(old["missing_reasons"], ["missing_value"])
        self.assertIsNotNone(old["key"])

        self.run_module("demo.step5_report")
        revoked = query_program_risk(PROGRAM_B, data_dir=self.data_dir)
        self.assertEqual(revoked["assessment_status"], "revoked")
        self.assertEqual((revoked["key"], revoked["control"]["status"], revoked["impact"], revoked["tier"]),
                         (None, "no_key", None, "Thấp"))
        self.assertTrue(revoked["evidence"]["programdata_observed"])

        unknown = query_program_risk(PROGRAM_A, data_dir=self.data_dir)
        self.assertEqual((unknown["assessment_status"], unknown["missing_reasons"]),
                         ("insufficient_data", ["missing_programdata"]))
        self.assertFalse(unknown["evidence"]["programdata_observed"])

        filtered = query_program_risk(OUTSIDE, data_dir=self.data_dir)
        self.assertEqual((filtered["assessment_status"], filtered["missing_reasons"], filtered["key"]),
                         ("insufficient_data", ["missing_upgrade_assessment"], PROGRAM_A))
