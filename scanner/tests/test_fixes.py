"""Test cho các việc sửa ở Phần 1 (không gọi mạng, không cần Helius key).
Chạy: python -m unittest discover -s tests -v
"""
from contextlib import redirect_stdout
import csv
from io import StringIO
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import base58
from solders.pubkey import Pubkey

from demo import step5_report as s5
from demo.db import connect
from demo.load_demo_fixture import seed
from demo.step3c_keys import DEFAULT_PUBKEY, parse_multisig, vault_pda, SQUADS_V4
from demo.step3j_pda import GOKI_DISC, INFRA, callers, native_treasury, parse_goki, parse_governance
from demo.step4_ml import wilson
from demo.step3k_docs import addresses_in, keyword_guess, verify, text_of
from demo.gold_merge import cohen_kappa

LOADER = "BPFLoaderUpgradeab1e11111111111111111111111"


def pk(i):
    return str(Pubkey.from_bytes(bytes([i]) * 32))


class TestPdaCallers(unittest.TestCase):
    def tx(self, inner):
        return {"meta": {"loadedAddresses": {"writable": [], "readonly": [LOADER]}, "innerInstructions": inner},
                "transaction": {"message": {"accountKeys": ["payer", "PDA", "OUTER", "TIMELOCK", "pd"],
                                            "instructions": [{"programIdIndex": 2, "accounts": [0, 1]}]}}}

    def test_two_levels(self):  # outer -> loader (stackHeight 2): program gọi là outer
        t = self.tx([{"index": 0, "instructions": [{"programIdIndex": 5, "accounts": [1, 4], "stackHeight": 2}]}])
        cpi, top = callers(t, "PDA")
        self.assertEqual(cpi.most_common(1)[0][0], "OUTER")

    def test_three_levels(self):  # outer -> timelock (2) -> loader (3): program gọi loader là timelock
        t = self.tx([{"index": 0, "instructions": [{"programIdIndex": 3, "accounts": [1], "stackHeight": 2},
                                                   {"programIdIndex": 5, "accounts": [1, 4], "stackHeight": 3}]}])
        cpi, _ = callers(t, "PDA")
        self.assertEqual(cpi.most_common(1)[0][0], "TIMELOCK")

    def test_pda_absent(self):
        cpi, top = callers(self.tx([]), "NOPE")
        self.assertFalse(cpi)
        self.assertFalse(top)


class TestPdaInfra(unittest.TestCase):
    def test_loader_is_never_controller(self):
        """PDA nằm trong lệnh top-level của loader (vd. SetAuthority) không làm loader thành program điều khiển."""
        tx = {"meta": {"loadedAddresses": {}, "innerInstructions": []},
              "transaction": {"message": {"accountKeys": ["payer", "PDA", LOADER],
                                          "instructions": [{"programIdIndex": 2, "accounts": [0, 1]}]}}}
        cpi, top = callers(tx, "PDA")
        self.assertFalse(top)
        self.assertIn(LOADER, INFRA)

    def test_goki(self):
        data = (GOKI_DISC + b"\x01" * 32 + b"\xfe" + struct.pack("<QqqIQ", 3, 86_400, 0, 1, 9)
                + struct.pack("<I", 5) + b"\x02" * 32 * 5)
        self.assertEqual(parse_goki(data), (3, 5, 86_400))
        self.assertIsNone(parse_goki(b"\x00" * 200))


class TestSquads(unittest.TestCase):
    def ms(self, config_authority):
        members = [bytes([i]) * 32 + b"\x07" for i in range(1, 4)]
        data = (b"\x00" * 8 + b"\x01" * 32 + config_authority + struct.pack("<HI", 2, 43_200) + b"\x00" * 16
                + b"\x00" + b"\xff" + struct.pack("<I", 3) + b"".join(members))
        return data

    def test_config_authority_default(self):
        th, tl, members, ca = parse_multisig(self.ms(base58.b58decode(DEFAULT_PUBKEY)))
        self.assertEqual((th, tl, len(members), ca), (2, 43_200, 3, None))

    def test_config_authority_set(self):
        th, tl, members, ca = parse_multisig(self.ms(bytes([9]) * 32))
        self.assertEqual(ca, pk(9))

    def test_vault_index_7(self):  # cùng seeds như SDK Squads v4: ["multisig", ms, "vault", u8 index]
        ms = pk(5)
        want = Pubkey.find_program_address([b"multisig", bytes(Pubkey.from_string(ms)), b"vault", bytes([7])],
                                           Pubkey.from_string(SQUADS_V4))[0]
        self.assertEqual(vault_pda(ms, 7), str(want))
        self.assertNotEqual(vault_pda(ms, 7), vault_pda(ms, 0))


class TestStructure(unittest.TestCase):
    def test_goki_controls_authority(self):
        import duckdb
        with duckdb.connect() as con:
            con.execute("create table multisig_other (pda varchar, threshold int, n_members int, time_lock_s int)")
            con.execute("insert into multisig_other values (?, 3, 5, 86400)", [pk(31)])
            con.execute("create table keys as select ? as pubkey, 'pda_unknown' as key_type, null as owner_program, "
                        "null as multisig, null as threshold, null as n_members, null as time_lock_s", [pk(31)])
            info = s5.make_resolver(con)(pk(31))
            self.assertEqual(info["structure"], s5.MS_TL)
            self.assertEqual((info["m"], info["n"], info["time_lock_seconds"]), (3, 5, 86400))
            self.assertIn("Goki", info["chain"])

    def test_time_lock_groups(self):
        self.assertEqual(s5.ms_structure(3, 0), s5.MS)
        self.assertEqual(s5.ms_structure(3, 600), s5.MS_SHORT)
        self.assertEqual(s5.ms_structure(3, 43_200), s5.MS_SHORT)
        self.assertEqual(s5.ms_structure(3, 86_400), s5.MS_TL)
        self.assertEqual(s5.ms_structure(1, 86_400), s5.MS1)  # 1 chữ ký = như khoá đơn

    def test_tiers(self):
        self.assertEqual(s5.tier(5e6, s5.MS_SHORT), "Đỏ")
        self.assertEqual(s5.tier(5e6, s5.MS_TL), "Vàng")
        self.assertEqual(s5.tier(5e6, s5.PDA_IMMUTABLE), "Thấp")
        self.assertEqual(s5.tier(5e6, s5.PDA_INACTIVE), "Chưa xác định")

    def test_resolver_chain(self):
        """PDA có owner -> program có upgrade authority là Squads v4 3/5 -> lấy cấu trúc multisig;
        program bất biến -> PDA của program bất biến; Squads có config_authority là ví -> khoá đơn."""
        import duckdb
        from demo.db import EXTRA_SCHEMA, SCHEMA
        con = duckdb.connect()
        con.execute(SCHEMA)
        con.execute(EXTRA_SCHEMA)
        con.execute("alter table squads_multisig add column config_authority varchar")
        con.execute("create table pda_controllers (pda varchar, controller varchar, method varchar)")
        con.execute("create table program_labels (program_id varchar, project varchar, confidence varchar)")
        P1, P2, VAULT, PDA1, PDA2, W, VAULT2, MS2, P3, PDA3, P4, PDA4 = (pk(i) for i in range(11, 23))
        con.executemany("insert into programs values (?, ?, now())", [(P1, "pd1"), (P2, "pd2"), (P3, "pd3")])
        con.executemany("insert into programdata values (?, 0, ?, now())", [("pd1", VAULT), ("pd2", None)])
        con.executemany("insert into keys values (?, ?, ?, ?, ?, ?, ?)", [
            (PDA1, "pda_unknown", P1, None, None, None, None), (PDA2, "pda_unknown", P2, None, None, None, None),
            (PDA3, "pda_unknown", P3, None, None, None, None), (PDA4, "pda_unknown", P4, None, None, None, None),
            (VAULT, "squads_v4", SQUADS_V4, "MS1", 3, 5, 0), (VAULT2, "squads_v4", SQUADS_V4, MS2, 3, 5, 172_800)])
        con.executemany("insert into squads_multisig values (?, ?, ?, ?, ?, ?)",
                        [("MS1", 3, 5, 0, "", None), (MS2, 3, 5, 172_800, "", W)])
        con.executemany("insert into pda_controllers values (?, ?, 'owner')",
                        [(PDA1, P1), (PDA2, P2), (PDA3, P3), (PDA4, P4)])
        r = s5.make_resolver(con)
        self.assertEqual(r(PDA1)["structure"], s5.MS)
        self.assertIn("Squads v4 3/5", r(PDA1)["detail"])
        self.assertIn("PDA của", r(PDA1)["chain"])
        self.assertEqual(r(PDA1, depth=3)["structure"], s5.PDA_UNVERIFIED)
        self.assertEqual(r(PDA2)["structure"], s5.PDA_IMMUTABLE)
        self.assertIn("không còn upgrade authority", r(PDA2)["detail"])
        self.assertEqual(s5.tier(5e6, r(PDA2)["structure"]), "Thấp")
        for pda in (PDA3, PDA4):
            with self.subTest(pda=pda):
                info = r(pda)
                self.assertEqual(s5.tier(5e6, info["structure"]), "Chưa xác định")
                self.assertIn("ProgramData", info["detail"])
                self.assertIn("PDA của", info["chain"])
        self.assertEqual(r(VAULT2)["structure"], s5.SINGLE)  # config_authority là ví thường

    def test_self_upgrading_program(self):
        """Program có upgrade authority là PDA của chính nó (Wormhole, CCIP, DAO tự deploy governance) -> tự quản,
        không phải "bất biến" và không lặp vô hạn."""
        import duckdb
        from demo.db import EXTRA_SCHEMA, SCHEMA
        con = duckdb.connect()
        con.execute(SCHEMA)
        con.execute(EXTRA_SCHEMA)
        con.execute("alter table squads_multisig add column config_authority varchar")
        con.execute("create table pda_controllers (pda varchar, controller varchar, method varchar)")
        con.execute("create table program_labels (program_id varchar, project varchar, confidence varchar)")
        P, PDA = pk(30), pk(31)
        con.execute("insert into programs values (?, 'pdx', now())", [P])
        con.execute("insert into programdata values ('pdx', 0, ?, now())", [PDA])
        con.execute("insert into keys values (?, 'pda_unknown', ?, null, null, null, null)", [PDA, P])
        con.execute("insert into pda_controllers values (?, ?, 'owner')", [PDA, P])
        r = s5.make_resolver(con)(PDA)
        self.assertEqual(r["structure"], s5.PDA_SELF)
        self.assertEqual(s5.tier(5e6, r["structure"]), "Đỏ")


class TestReportValues(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        local_dir = Path(temp.name)
        self.data_dir = local_dir / "data"
        self.data_dir.mkdir()
        paths = patch.multiple(s5.config, LOCAL_DIR=local_dir, DATA_DIR=self.data_dir,
                               DB_PATH=self.data_dir / "demo.duckdb")
        paths.start()
        self.addCleanup(paths.stop)
        with connect() as con:
            seed(con)
        (self.data_dir / "metrics.json").write_text(
            '{"importance": {}, "n_deep_programs": 0, "n_seed_programs": 2, "n_seed_projects": 2,'
            ' "candidate_recall": 0, "label_counts": {"cao": 2}}', encoding="utf-8")

    def report_rows(self):
        with redirect_stdout(StringIO()):
            s5.main()
        authorities = {row["project"]: row for row in self.read_csv("risk_scores.csv")}
        keys = {row["key"]: row for row in self.read_csv("key_scores.csv")}
        return authorities, keys

    def read_csv(self, filename):
        with (self.data_dir / filename).open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))

    def test_credits_require_a_valid_snapshot_time(self):
        for since, expected in ((None, None), ("chưa ghi", None), ("2026-12-12T00:00:00", 3)):
            with self.subTest(since=since):
                with connect() as con:
                    con.execute("delete from credit_log")
                    con.execute("insert into credit_log values ('2026-12-11', 'fixture', 5), "
                                "('2026-12-13', 'fixture', 3)")
                    con.execute("insert or replace into run_meta values ('defillama_time', ?)", [since])
                self.report_rows()
                stats = json.loads((self.data_dir / "stats.json").read_text(encoding="utf-8"))
                self.assertEqual(stats["snapshot"]["credits_this_run"], expected)

    def test_time_lock_boundary_changes_tier_without_changing_score(self):
        # Theo §6.2, điểm giữ nguyên qua ngưỡng 24 giờ.
        compared_fields = ("target", "authority_type", "key", "m", "n", "v", "k_power", "k_pq", "k_active", "risk")
        first = None
        for seconds, expected_tier in ((86_399, "Đỏ"), (86_400, "Vàng")):
            with self.subTest(seconds=seconds):
                with connect() as con:
                    con.execute("update keys set time_lock_s = ? where key_type = 'squads_v4'", [seconds])
                    con.execute("update squads_multisig set time_lock_s = ?", [seconds])
                authorities, keys = self.report_rows()
                row = authorities["fixture-upgrade-a"]
                actual = tuple(row[field] for field in compared_fields)
                if first is None:
                    first = actual
                else:
                    self.assertEqual(actual, first)
                self.assertEqual((row["authority_type"], row["m"], row["n"]), ("upgrade", "3", "5"))
                self.assertEqual(tuple(float(row[field]) for field in ("v", "k_power", "k_pq", "k_active")),
                                 (5_000_000, 1, 1, 1))
                self.assertEqual((int(row["time_lock_seconds"]), float(row["risk"]), row["tier"]),
                                 (seconds, 5_000_000, expected_tier))
                key = keys[row["key"]]
                self.assertEqual((float(key["risk_tvl"]), key["tier"]), (5_000_000, expected_tier))

    def test_shared_upgrade_key_counts_project_tvl_once_in_csv(self):
        program = pk(28)
        programdata = str(Pubkey.find_program_address(
            [bytes(Pubkey.from_string(program))], Pubkey.from_string(LOADER)
        )[0])
        with connect() as con:
            original, authority = con.execute("""
                select p.program_id, d.upgrade_authority
                from program_labels l join programs p using (program_id)
                join programdata d using (programdata)
                where l.project = 'fixture-upgrade-a'
            """).fetchone()
            con.execute("""
                insert into programdata
                select ?, d.last_upgrade_slot, d.upgrade_authority, d.fetched_at
                from programs p join programdata d using (programdata) where p.program_id = ?
            """, [programdata, original])
            con.execute("insert into programs (program_id, programdata) values (?, ?)", [program, programdata])
            con.execute("""
                insert into program_labels
                select ?, project, prob, confidence, source, evidence, fork_of
                from program_labels where program_id = ?
            """, [program, original])
        _, keys = self.report_rows()
        rows = [row for row in self.read_csv("risk_scores.csv")
                if row["project"] == "fixture-upgrade-a" and row["authority_type"] == "upgrade"]
        self.assertCountEqual([row["target"] for row in rows], [original, program])
        self.assertEqual({(row["key"], float(row["v"]), float(row["risk"])) for row in rows},
                         {(authority, 5_000_000, 5_000_000)})
        key = keys[authority]
        self.assertEqual((key["n_quyen"], key["n_program"], key["n_du_an"]), ("2", "2", "1"))
        self.assertEqual((float(key["v_tvl"]), float(key["known_v_tvl"]), float(key["risk_tvl"])),
                         (5_000_000, 5_000_000, 5_000_000))

    def test_report_header_shows_source_from_snapshot_metadata(self):
        def report_header():
            self.report_rows()
            page = (self.data_dir / "report.html").read_text(encoding="utf-8")
            return page.split("</h1>", 1)[1].split('<div class="kpi">', 1)[0]

        fixture_header = report_header()
        self.assertIn("Dữ liệu mẫu", fixture_header)
        self.assertIn("upgrade-fixture-v1", fixture_header)
        self.assertNotIn("DefiLlama", fixture_header)

        with connect() as con:
            con.execute("update run_meta set v = 'Bộ dữ liệu nội bộ & thử nghiệm' where k = 'source'")
        metadata_header = report_header()
        self.assertIn("Bộ dữ liệu nội bộ &amp; thử nghiệm", metadata_header)
        self.assertNotIn("Dữ liệu mẫu", metadata_header)

    def test_missing_value_remains_blank_in_both_csvs(self):
        authorities, keys = self.report_rows()
        known = authorities["fixture-upgrade-a"]
        self.assertEqual((float(known["risk"]), known["tier"]), (5_000_000, "Vàng"))
        missing = authorities["fixture-upgrade-b"]
        self.assertEqual((missing["v"], missing["risk"], missing["tier"]), ("", "", "Chưa xác định"))
        key = keys[missing["key"]]
        self.assertEqual((key["v_tvl"], key["risk_tvl"], key["risk_sort"], key["tier"]),
                         ("", "", "", "Chưa xác định"))
        self.assertEqual(missing["missing_reasons"], "missing_value")
        self.assertEqual((key["has_missing"], key["n_missing_parts"], key["missing_reasons"]),
                         ("True", "1", "missing_value"))
        self.assertEqual(key["known_v_tvl"], "")
        page = (self.data_dir / "report.html").read_text(encoding="utf-8")
        self.assertIn("Thiếu giá trị (V)", page)
        self.assertIn("TVL đã biết", page)
        stats = json.loads((self.data_dir / "stats.json").read_text(encoding="utf-8"))["scores"]
        self.assertIsNone(stats["tvl_behind_keys"])
        self.assertEqual(stats["known_tvl_behind_keys"], 5_000_000)
        self.assertEqual(stats["n_ecosystem_values_missing"]["tvl"], 1)
        self.assertEqual(stats["authority_missing_reasons"], {"missing_value": 1})
        self.assertEqual(stats["n_key_parts_missing"], 1)

    def test_zero_value_remains_a_number_in_both_csvs(self):
        with connect() as con:
            con.execute("update protocols set tvl_solana = 0 where slug = 'fixture-upgrade-b'")
        authorities, keys = self.report_rows()
        zero = authorities["fixture-upgrade-b"]
        self.assertEqual((float(zero["v"]), float(zero["risk"]), zero["tier"]), (0, 0, "Thấp"))
        key = keys[zero["key"]]
        self.assertEqual((float(key["v_tvl"]), float(key["risk_tvl"]), float(key["risk_sort"]), key["tier"]),
                         (0, 0, 0, "Thấp"))
        self.assertEqual((zero["missing_reasons"], key["has_missing"], key["n_missing_parts"]), ("", "False", "0"))
        self.assertEqual(float(key["known_risk_tvl"]), 0)

    def test_missing_project_value_makes_shared_key_total_unknown(self):
        with connect() as con:
            con.execute("""
                update programdata set upgrade_authority = (select min(upgrade_authority) from programdata)
            """)
            for project, program in (("fixture-upgrade-a", pk(25)), ("fixture-upgrade-b", pk(26))):
                con.execute("""
                    insert into programs (program_id, programdata)
                    select ?, programdata from programs join program_labels using (program_id) where project = ?
                """, [program, project])
                con.execute("""
                    insert into program_labels (program_id, project, confidence, source) values (?, ?, 'cao', 'fixture')
                """, [program, project])
            con.execute("""
                insert into mints (mint, slug, mint_authority, price_usd, mcap_usd)
                select ?, 'fixture-token', min(upgrade_authority), 2, 230000 from programdata
            """, [pk(27)])
        authorities, keys = self.report_rows()
        known = authorities["fixture-upgrade-a"]
        self.assertEqual((float(known["risk"]), known["tier"]), (5_000_000, "Vàng"))
        key = keys[known["key"]]
        self.assertEqual(key["n_quyen"], "5")
        self.assertEqual((key["v_tvl"], key["risk_tvl"], key["risk_sort"], key["tier"]),
                         ("", "", "", "Chưa xác định"))
        self.assertEqual((key["has_missing"], key["n_missing_parts"], key["missing_reasons"]),
                         ("True", "1", "missing_value"))
        self.assertEqual(float(key["known_v_tvl"]), 5_000_000)
        self.assertEqual(float(key["known_risk_tvl"]), 5_000_000)
        self.assertEqual(float(key["known_v_token"]), 230_000)
        self.assertEqual(float(key["known_risk_token"]), 230_000)

    def set_controller(self, *, has_programdata):
        controller, programdata = pk(23), pk(24)
        with connect() as con:
            authority = con.execute("""
                select upgrade_authority from programdata join programs using (programdata)
                join program_labels using (program_id) where project = 'fixture-upgrade-a'
            """).fetchone()[0]
            con.execute("update keys set key_type = 'pda_unknown' where pubkey = ?", [authority])
            con.execute("insert into pda_controllers (pda, controller, method) values (?, ?, 'owner')",
                        [authority, controller])
            con.execute("insert into programs (program_id, programdata) values (?, ?)", [controller, programdata])
            if has_programdata:
                con.execute("insert into programdata values (?, 1, null, now())", [programdata])
        return authority

    def test_controller_without_programdata_keeps_known_value(self):
        authority = self.set_controller(has_programdata=False)
        authorities, keys = self.report_rows()
        missing = authorities["fixture-upgrade-a"]
        self.assertEqual((float(missing["risk"]), missing["tier"]), (5_000_000, "Chưa xác định"))
        self.assertIn("chưa đọc được ProgramData", missing["detail"])
        self.assertEqual(missing["missing_reasons"], "missing_controller_programdata")
        key = keys[authority]
        self.assertEqual((key["tier"], key["has_missing"], key["n_missing_parts"]), ("Chưa xác định", "True", "1"))
        self.assertEqual(float(key["known_v_tvl"]), 5_000_000)
        self.assertEqual(key["missing_reasons"], "missing_controller_programdata")
        page = (self.data_dir / "report.html").read_text(encoding="utf-8")
        self.assertIn("Thiếu ProgramData của controller", page)
        stats = json.loads((self.data_dir / "stats.json").read_text(encoding="utf-8"))["scores"]
        self.assertEqual(stats["key_missing_reasons"]["missing_controller_programdata"], 1)
        self.assertEqual(stats["known_eco_tvl_by_structure"][s5.PDA_UNVERIFIED], 5_000_000)

    def test_controller_with_null_authority_is_verified_immutable(self):
        authority = self.set_controller(has_programdata=True)
        authorities, keys = self.report_rows()
        verified = authorities["fixture-upgrade-a"]
        self.assertEqual((verified["structure"], verified["tier"]), (s5.PDA_IMMUTABLE, "Thấp"))
        self.assertEqual(keys[authority]["tier"], "Thấp")
        self.assertEqual((verified["missing_reasons"], keys[authority]["has_missing"]), ("", "False"))


class TestGovernance(unittest.TestCase):
    def test_parse_v2(self):
        cfg = (bytes([0, 60]) + struct.pack("<Q", 1) + struct.pack("<II", 86_400, 259_200) + b"\x00"
               + bytes([0, 60]) + bytes([2]) + struct.pack("<Q", 1) + b"\x00" + bytes([2]) + struct.pack("<I", 3_600))
        data = bytes([18]) + b"\x01" * 64 + b"\x00" * 4 + cfg + b"\x00" * 130
        self.assertEqual(parse_governance(data), (259_200, 86_400, 3_600))

    def test_not_governance(self):
        self.assertIsNone(parse_governance(bytes([14]) + b"\x00" * 200))

    def test_native_treasury_deterministic(self):
        g = pk(3)
        self.assertEqual(native_treasury("GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw", g),
                         native_treasury("GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw", g))


class TestScoring(unittest.TestCase):
    def test_wilson(self):
        lo, hi = wilson(30, 33)
        self.assertTrue(0.75 < lo < 0.80 and 0.96 < hi < 0.99)
        self.assertIsNone(wilson(0, 0))

    def test_kappa(self):
        self.assertAlmostEqual(cohen_kappa(list("aabb"), list("aabb")), 1.0)
        self.assertAlmostEqual(cohen_kappa(list("abab"), list("abba")), 0.0)


class TestDocs(unittest.TestCase):
    def test_extract_and_verify(self):
        t = text_of('<p>Lending program: <code>KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD</code>.</p><p>0xdead</p>')
        a = addresses_in(t)
        self.assertEqual(list(a), ["KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD"])
        rec = keyword_guess("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", a["KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD"])
        self.assertTrue(verify(rec, "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", t))
        fake = {"quote": "Invented KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD"}
        self.assertFalse(verify(fake, "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", t))


class TestGoldLeak(unittest.TestCase):
    def test_export_has_no_prediction_columns(self):
        from demo.export_gold import COLUMNS
        for bad in ("project", "prob", "confidence", "evidence", "nhom", "note"):
            self.assertNotIn(bad, COLUMNS)


if __name__ == "__main__":
    unittest.main()
