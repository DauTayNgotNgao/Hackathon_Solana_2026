"""Kiểm tra CLI đọc đúng dữ liệu và bằng chứng từ snapshot đã xuất."""

import asyncio
import csv
from importlib.metadata import PackageNotFoundError, version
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
                for field in ("authority_type", "structure", "key", "tier", "pq_status"):
                    self.assertEqual(result[field], rows[program_id][field])
                for field in ("v", "k_power", "k_pq", "k_active", "risk"):
                    value = rows[program_id][field]
                    self.assertEqual(result[field], float(value) if value else None)
                self.assertEqual((result["m"], result["n"], result["time_lock_seconds"]), (3, 5, 86_400))
                self.assertEqual((result["k_pq"], result["pq_status"]), (1, "unverified"))
                self.assertEqual(result["evidence"]["source"], "fixture")
                self.assertTrue(result["evidence"]["programdata_observed"])
                snap = result["snapshot"]
                self.assertEqual((snap["snapshot_id"], snap["slot"], snap["captured_at"]),
                                 ("upgrade-fixture-v1", 424_242, "2026-12-12T00:00:00"))
        self.assertEqual(before, {path.name: path.stat().st_mtime_ns for path in self.data_dir.iterdir()})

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

    def test_mcp_stdio_returns_same_snapshot_results_as_cli(self):
        try:
            version("mcp")
        except PackageNotFoundError:
            self.skipTest("Cài requirements-mcp.txt để chạy test MCP.")
        from mcp import Client, StdioServerParameters

        self.build_snapshot()
        cases = (
            (PROGRAM_A, "assessed", 5_000_000, "Vàng"),
            (PROGRAM_B, "insufficient_data", None, "Chưa xác định"),
            (OUTSIDE, "not_found", None, None),
        )
        expected = {program_id: json.loads(self.run_module("demo.query_risk", program_id))
                    for program_id, *_ in cases}
        before = {path.relative_to(self.local_dir): path.stat().st_mtime_ns
                  for path in self.local_dir.rglob("*")}
        server = StdioServerParameters(
            command=sys.executable,
            args=["-m", "demo.mcp_server"],
            cwd=Path(__file__).resolve().parents[1],
            env={"LOCAL_DIR": str(self.local_dir), "PYTHONDONTWRITEBYTECODE": "1"},
        )

        async def verify():
            async with asyncio.timeout(30), Client(server) as client:
                tools = (await client.list_tools()).tools
                self.assertEqual([tool.name for tool in tools], ["check_program_risk"])
                tool = tools[0]
                self.assertEqual(tool.input_schema["required"], ["program_id"])
                self.assertEqual(tool.output_schema["type"], "object")
                self.assertTrue(tool.annotations.read_only_hint)
                self.assertFalse(tool.annotations.open_world_hint)
                for program_id, status, score, tier in cases:
                    with self.subTest(program_id=program_id):
                        result = await client.call_tool("check_program_risk", {"program_id": program_id})
                        self.assertFalse(result.is_error, result.content)
                        payload = result.structured_content
                        self.assertEqual(payload, expected[program_id])
                        self.assertEqual(json.loads(result.content[0].text), payload)
                        self.assertEqual((payload["assessment_status"], payload["risk"], payload["tier"]),
                                         (status, score, tier))

        asyncio.run(verify())
        self.assertEqual(before, {path.relative_to(self.local_dir): path.stat().st_mtime_ns
                                  for path in self.local_dir.rglob("*")})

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
        self.assertEqual((revoked["key"], revoked["k_active"], revoked["risk"], revoked["tier"]), (None, 0, None, None))
        self.assertTrue(revoked["evidence"]["programdata_observed"])

        unknown = query_program_risk(PROGRAM_A, data_dir=self.data_dir)
        self.assertEqual((unknown["assessment_status"], unknown["missing_reasons"]),
                         ("insufficient_data", ["missing_programdata"]))
        self.assertFalse(unknown["evidence"]["programdata_observed"])

        filtered = query_program_risk(OUTSIDE, data_dir=self.data_dir)
        self.assertEqual((filtered["assessment_status"], filtered["missing_reasons"], filtered["key"]),
                         ("insufficient_data", ["missing_upgrade_assessment"], PROGRAM_A))
