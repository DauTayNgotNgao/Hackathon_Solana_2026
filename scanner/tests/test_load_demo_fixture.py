"""Kiểm tra loader qua lệnh thật trong thư mục tạm, không gọi RPC."""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import duckdb
from solders.pubkey import Pubkey


class TestLoadDemoFixture(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.local_dir = Path(temp.name) / "fixture"
        self.db_path = self.local_dir / "data" / "demo.duckdb"

    def test_monorepo_paths(self):
        from unittest.mock import patch
        from demo.paths import ROOT, local_dir
        from demo.load_demo_fixture import fixture_dir

        self.assertEqual(ROOT, Path(__file__).resolve().parents[2])
        with patch.dict(os.environ, LOCAL_DIR="sample"):
            self.assertEqual(local_dir(), ROOT / "sample")
        with patch.dict(os.environ, LOCAL_DIR=str(ROOT / "local" / "fixture-test")):
            with self.assertRaisesRegex(SystemExit, "dữ liệu vận hành"):
                fixture_dir()

    def run_loader(self, local_dir):
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        if local_dir is None:
            env.pop("LOCAL_DIR", None)
        else:
            env["LOCAL_DIR"] = str(local_dir)
        return subprocess.run(
            [sys.executable, "-m", "demo.load_demo_fixture"],
            cwd=Path(__file__).resolve().parents[1],
            env=env,
            capture_output=True,
            encoding="utf-8",
            timeout=30,
        )

    def fixture_rows(self):
        with duckdb.connect(str(self.db_path), read_only=True) as con:
            return con.execute("""
                select l.program_id, l.source, d.upgrade_authority, pr.tvl_solana,
                       k.key_type, k.threshold, k.n_members, k.time_lock_s
                from program_labels l
                join programs p using (program_id)
                join programdata d using (programdata)
                join protocols pr on pr.slug = l.project
                join keys k on k.pubkey = d.upgrade_authority
                order by l.project
            """).fetchall()

    def test_loads_the_same_two_upgrade_authorities_twice(self):
        first = self.run_loader(self.local_dir)
        self.assertEqual(first.returncode, 0, first.stderr)
        rows = self.fixture_rows()
        self.assertEqual(len(rows), 2)
        for row, value in zip(rows, (5_000_000, None)):
            program_id, source, authority, *details = row
            self.assertEqual(str(Pubkey.from_string(program_id)), program_id)
            self.assertEqual(source, "fixture")
            self.assertEqual(str(Pubkey.from_string(authority)), authority)
            self.assertEqual(details, [value, "squads_v4", 3, 5, 86_400])
        self.assertNotEqual(rows[0][2], rows[1][2])

        second = self.run_loader(self.local_dir)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(first.stdout, second.stdout)
        self.assertEqual(rows, self.fixture_rows())

        with duckdb.connect(str(self.db_path), read_only=True) as con:
            self.assertEqual(con.execute("select count(*) from program_labels").fetchone()[0], 2)
            self.assertEqual(dict(con.execute("select k, v from run_meta").fetchall()), {
                "source": "fixture",
                "snapshot_id": "upgrade-fixture-v1",
                "programdata_slot": "424242",
                "programdata_time": "2026-12-12T00:00:00",
                "custody_time": "2026-12-12T00:00:00",
            })
        metrics = json.loads(self.db_path.with_name("metrics.json").read_text(encoding="utf-8"))
        self.assertEqual(metrics["snapshot_id"], "upgrade-fixture-v1")
        self.assertEqual(metrics["label_counts"], {"cao": 2})

    def test_refuses_an_existing_non_fixture_db_without_writing(self):
        self.db_path.parent.mkdir(parents=True)
        with duckdb.connect(str(self.db_path)) as con:
            con.execute("create table run_meta (k varchar primary key, v varchar)")
            con.execute("insert into run_meta values ('source', 'rpc')")
        before = self.db_path.read_bytes()

        result = self.run_loader(self.local_dir)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Từ chối ghi vào DuckDB", result.stderr)
        self.assertEqual(self.db_path.read_bytes(), before)
        self.assertFalse(self.db_path.with_name("metrics.json").exists())

    def test_requires_explicit_local_dir(self):
        result = self.run_loader(None)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Đặt LOCAL_DIR", result.stderr)

    def test_refuses_a_directory_with_secrets(self):
        (self.local_dir / "secrets").mkdir(parents=True)
        result = self.run_loader(self.local_dir)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Từ chối nạp fixture vào thư mục dữ liệu vận hành", result.stderr)
        self.assertFalse(self.db_path.parent.exists())
