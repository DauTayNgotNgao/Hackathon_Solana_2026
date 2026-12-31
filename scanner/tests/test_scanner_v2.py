"""Scanner v2: phân giải khoá từ DuckDB, V đo theo tài sản thật, chấm theo số khoá (specs/scanner/spec.md)."""
from contextlib import redirect_stdout
import hashlib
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
from demo.keygraph import cost
from demo.resolver import Resolver
from demo.step3c_keys import GUARD_DISC, ms_v4_members, parse_guard
from demo.custody_all import merge_holder_items, parse_token_account, portfolio_rows
from demo.step3n_dao import max_weight, min_voters, parse_realm, parse_tor

USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


def pk(i):
    return str(Pubkey.from_bytes(bytes([i]) * 32))


def wallet(i):
    """Khoá on-curve thật (khoá công khai của seed i)."""
    from solders.keypair import Keypair
    return str(Keypair.from_seed(bytes([i]) * 32).pubkey())


class DbCase(unittest.TestCase):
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
        self.con = connect()
        self.addCleanup(lambda: self.con.close())  # đóng kết nối hiện tại (Windows khoá file đang mở)
        self.con.execute("""create table if not exists program_labels (program_id varchar primary key, project varchar,
            prob double, confidence varchar, source varchar, evidence varchar, fork_of varchar)""")

    def program(self, pid, auth, slug=None, tvl=None):
        pdx = "pd" + pid[:6]
        self.con.execute("insert or replace into programs values (?, ?, now())", [pid, pdx])
        self.con.execute("insert or replace into programdata values (?, 1, ?, now())", [pdx, auth])
        if slug:
            self.con.execute("insert or replace into program_labels values (?, ?, 1, 'cao', 'test', '', null)",
                             [pid, slug])
            self.con.execute("insert or replace into protocols (slug, name, tvl_solana) values (?, ?, ?)",
                             [slug, slug, tvl])

    def vault(self, owner, program, value, slug=None, mint=USDC):
        self.con.execute("insert or replace into custody values (?, ?, ?, 1, ?, 'test', ?, null, now())",
                         [owner, mint, value, value, slug])
        if program:
            self.con.execute("insert or replace into pda_controllers (pda, controller, method) values (?, ?, 'owner')",
                             [owner, program])

    def squads(self, vault, ms, th, members, tl=0, perms=None, ca=None):
        self.con.execute("insert or replace into keys values (?, 'squads_v4', ?, ?, ?, ?, ?)",
                         [vault, "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf", ms, th, len(members), tl])
        self.con.execute("insert or replace into squads_multisig values (?, ?, ?, ?, ?, ?)",
                         [ms, th, len(members), tl, ",".join(members), ca])
        for i, m in enumerate(members):
            mask = perms[i] if perms else 7
            self.con.execute("insert or replace into ms_members values (?, ?, ?, ?, ?)",
                             [ms, m, bool(mask & 1), bool(mask & 2), bool(mask & 4)])

    def score(self):
        res = s5.Resolver(self.con)
        assets = s5.Assets(self.con, res)
        tvl, measured = s5.protocol_coverage(self.con, assets)
        rows = s5.score_rows(s5.authority_rows(self.con, res, assets), res, assets, tvl, measured)
        return rows, assets, tvl, measured

    def row(self, rows, target, kind="upgrade"):
        return next(r for r in rows if r["target"] == target and r["authority_type"] == kind)


class TestValue(DbCase):
    def test_ac30_program_value_is_its_own_vaults_not_protocol_tvl(self):
        """Dự án TVL 100 tr đo đủ: program A giữ 95 tr; program B (không giữ vault) có v_direct = 0, không phải 100 tr."""
        A, B = pk(1), pk(2)
        self.program(A, wallet(3), "proto", 100e6)
        self.program(B, wallet(4), "proto", 100e6)
        self.vault(pk(10), A, 95e6, "proto")
        rows, *_ = self.score()
        a, b = self.row(rows, A), self.row(rows, B)
        self.assertEqual((a["v_direct"], a["v_status"], a["q_keys"], a["tier"]), (95e6, "measured", 1, "Đỏ"))
        self.assertEqual((b["v_direct"], b["v_status"], b["tier"]), (0.0, "measured", "Thấp"))

    def test_ac31_partial_is_at_least_and_upper_bound_never_red(self):
        A, B = pk(1), pk(2)
        self.program(A, wallet(3), "proto", 100e6)
        self.program(B, wallet(4), "proto", 100e6)
        self.vault(pk(10), A, 30e6, "proto")  # chỉ đo được 30%
        rows, *_ = self.score()
        a, b = self.row(rows, A), self.row(rows, B)
        self.assertEqual((a["v_direct"], a["v_status"], a["tier"]), (30e6, "partial", "Đỏ"))  # ít nhất 30 tr
        self.assertEqual((b["v_direct"], b["v_upper"], b["v_status"], b["tier"]),
                         (None, 100e6, "upper_bound", "Chưa xác định"))
        self.assertIn("v_upper_bound_only", b["missing_reasons"])

    def test_ac41_over_110_needs_review(self):
        A = pk(1)
        self.program(A, wallet(3), "proto", 10e6)
        self.vault(pk(10), A, 12e6, "proto")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["v_status"], r["tier"]), ("needs_review", "Chưa xác định"))

    def test_ac32_v_direct_only_own_pdas(self):
        """PDA của P là upgrade authority của Q: v_direct của P không gồm vault của Q (chỉ ghi làm bằng chứng)."""
        P, Q, PDA_P = pk(1), pk(2), pk(20)
        self.program(P, wallet(5))
        self.program(Q, PDA_P, "q", 10e6)
        self.con.execute("insert into pda_controllers (pda, controller, method) values (?, ?, 'owner')", [PDA_P, P])
        self.vault(pk(21), Q, 10e6, "q")
        rows, assets, *_ = self.score()
        self.assertIsNone(self.row(rows, P)["v_direct"])
        self.assertEqual(assets.controls_programs(P), [Q])
        self.assertEqual(self.row(rows, Q)["q_keys"], 1)  # Q -> PDA của P -> ví của P

    def test_ac42_mint_and_freeze_are_not_losses(self):
        M = pk(90)
        self.con.execute("insert into mints (mint, slug, mint_authority, freeze_authority, mcap_usd) "
                         "values (?, 'tok', ?, ?, 5e8)", [M, wallet(91), wallet(92)])
        rows, *_ = self.score()
        for kind in ("mint", "freeze"):
            r = self.row(rows, M, kind)
            self.assertEqual((r["v_direct"], r["v_context"], r["v_status"], r["tier"]),
                             (None, 5e8, "not_monetary", "Thấp"))

    def test_ac43_orca_old_program_no_longer_red_with_protocol_tvl(self):
        """Lỗi cũ: Token Swap V2 của Orca nhận 198 tr TVL của cả dự án và xếp Đỏ sau ví đơn."""
        whirl, swap = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", "9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP"
        V, MS = pk(30), pk(31)
        self.squads(V, MS, 5, [wallet(i) for i in range(40, 52)], tl=86_400)
        self.program(whirl, V, "orca-dex", 198e6)
        self.program(swap, wallet(7), "orca-dex", 198e6)
        rows, *_ = self.score()  # chưa đo vault: chỉ có TVL
        s = self.row(rows, swap)
        self.assertEqual((s["v_direct"], s["v_status"], s["tier"]), (None, "upper_bound", "Chưa xác định"))
        # đã đo: Whirlpool giữ 190 tr, Token Swap V2 giữ 0,5 tr
        self.con.execute("insert into vaults values (?, ?, 'orca', ?, ?, 0, 6, 1, ?, 'pool_account', 'x', 1, now())",
                         [pk(60), whirl, pk(61), USDC, 190e6])
        self.con.execute("insert into vaults values (?, ?, 'orca', ?, ?, 0, 6, 1, ?, 'pool_account', 'x', 1, now())",
                         [pk(62), swap, pk(63), USDC, 0.5e6])
        for p in (whirl, swap):
            self.con.execute("insert into vault_runs (program_id, case_key) values (?, 'orca')", [p])
        rows, *_ = self.score()
        s, w = self.row(rows, swap), self.row(rows, whirl)
        self.assertEqual((s["v_direct"], s["v_status"], s["tier"]), (0.5e6, "measured", "Vàng"))
        self.assertEqual((w["v_direct"], w["q_keys"], w["delay_s"], w["tier"]), (190e6, 5, 86_400, "Vàng"))


class TestKeys(DbCase):
    def test_ac33_multisig_counts_voters_and_executor(self):
        A, V, MS = pk(1), pk(30), pk(31)
        members = [wallet(i) for i in range(40, 45)]
        self.squads(V, MS, 2, members, perms=[1, 2, 2, 2, 6])
        self.program(A, V, "p", 5e6)
        self.vault(pk(10), A, 5e6, "p")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["q_keys"], r["n"]), (2, 4))
        self.assertIn(members[4], r["keys"])
        self.assertEqual(r["tier"], "Đỏ")  # multisig không time lock vẫn là "yếu" khi xếp hạng

    def test_ac34_config_authority_wallet_needs_one_key(self):
        A, V, MS, CA = pk(1), pk(30), pk(31), wallet(9)
        self.squads(V, MS, 4, [wallet(i) for i in range(40, 47)], tl=172_800, ca=CA)
        self.program(A, V, "p", 5e6)
        self.vault(pk(10), A, 5e6, "p")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["q_keys"], r["keys"], r["config_authority"], r["tier"]), (1, CA, CA, "Đỏ"))

    def test_ac35_guard_with_falcon_guardian(self):
        A, AUTH = pk(1), pk(50)
        self.con.execute("insert into guards values (?, ?, ?, ?, ?, ?, 1, 172800, 86400, 0)",
                         [AUTH, pk(51), pk(52), wallet(53), f"{pk(54)},{wallet(55)}", "falcon,ed25519"])
        self.con.execute("insert into keys values (?, 'pda_program', ?, ?, null, null, null)", [AUTH, pk(52), pk(51)])
        self.program(A, AUTH, "p", 50e6)
        self.vault(pk(10), A, 50e6, "p")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["q_keys"], r["delay_s"], r["pq_signer"], r["tier"]), (1, 86_400, True, "Vàng"))
        self.con.execute("update guards set guardian_kinds = 'falcon,falcon'")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["control_status"], r["pq_signer"], r["tier"]), ("pq_blocked", True, "Thấp"))

    def test_ac44_falcon_member_cannot_be_forged(self):
        A, V, MS = pk(1), pk(30), pk(31)
        members = [wallet(40), wallet(41), pk(42)]
        self.con.execute("insert into keys values (?, 'falcon', 'vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny', "
                         "null, null, null, null)", [pk(42)])
        self.squads(V, MS, 3, members)
        self.program(A, V, "p", 5e6)
        self.vault(pk(10), A, 5e6, "p")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["control_status"], r["pq_signer"], r["tier"]), ("pq_blocked", True, "Thấp"))

    def test_ac36_self_governed_program_is_unknown(self):
        P, PDA = pk(1), pk(60)
        self.program(P, PDA, "p", 5e6)
        self.con.execute("insert into pda_controllers (pda, controller, method) values (?, ?, 'owner')", [PDA, P])
        self.vault(pk(10), P, 5e6, "p")
        r = self.row(self.score()[0], P)
        self.assertEqual((r["tier"], r["control_status"]), ("Chưa xác định", "unknown"))
        self.assertIn("self_governed_program", r["missing_reasons"])

    def test_ac37_immutable_controller_has_no_key(self):
        P, Q, PDA = pk(1), pk(2), pk(61)
        self.program(P, None)
        self.program(Q, PDA, "q", 5e6)
        self.con.execute("insert into pda_controllers (pda, controller, method) values (?, ?, 'owner')", [PDA, P])
        self.vault(pk(10), Q, 5e6, "q")
        r = self.row(self.score()[0], Q)
        self.assertEqual((r["tier"], r["control_status"]), ("Thấp", "no_key"))

    def test_ac38_dao_uses_top_voters(self):
        A, DAO = pk(1), pk(70)
        voters = [wallet(i) for i in range(71, 74)]
        self.con.execute("insert into keys values (?, 'spl_governance', ?, null, null, null, null)",
                         [DAO, "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw"])
        self.con.execute("insert into dao_config values (?, 'Gov', ?, 259200, 86400, 0)", [DAO, pk(75)])
        self.con.execute("insert into dao_power values (?, ?, ?, 60, 50, ?, ?, null)",
                         [DAO, pk(75), pk(76), ",".join(voters), voters[0]])
        self.program(A, DAO, "p", 5e6)
        self.vault(pk(10), A, 5e6, "p")
        r = self.row(self.score()[0], A)
        self.assertEqual((r["q_keys"], r["keys"], r["delay_s"], r["tier"]), (1, voters[0], 345_600, "Vàng"))

    def test_direct_custody_of_wallet(self):
        W = wallet(80)
        self.vault(W, None, 3e6, "treasury")
        r = self.row(self.score()[0], W, "custody")
        self.assertEqual((r["q_keys"], r["v_direct"], r["v_status"], r["tier"]), (1, 3e6, "measured", "Đỏ"))


class TestProtocol(DbCase):
    def test_ac39_curve_and_shared_key_counted_once(self):
        A, B, C, W, V, MS = pk(1), pk(2), pk(3), wallet(5), pk(30), pk(31)
        for p in (A, B):
            self.program(p, W, "proto", 100e6)
        self.squads(V, MS, 3, [wallet(i) for i in range(40, 45)])
        self.program(C, V, "proto", 100e6)
        self.vault(pk(10), A, 20e6, "proto")
        self.vault(pk(11), B, 10e6, "proto")
        self.vault(pk(12), C, 70e6, "proto")
        rows, assets, tvl, measured = self.score()
        p = s5.protocol_exposure(rows, assets, {}, tvl, measured)[0]
        self.assertEqual((p["v_direct_total"], p["s1"], p["k50"], p["keys_total"], p["v_status"]),
                         (100e6, 30e6, 3, 6, "measured"))
        keys = {k["key"]: k for k in s5.key_scores(rows, assets)}
        self.assertEqual(keys[W]["alone_v_direct"], 30e6)

    def test_ac40_report_files_and_v2_snapshot(self):
        self.program(pk(1), wallet(5), "proto", 10e6)
        self.vault(pk(10), pk(1), 10e6, "proto")
        self.con.execute("insert or replace into run_meta values ('source', 'Bộ dữ liệu & thử'), "
                         "('defillama_time', '2026-12-12T00:00:00')")
        self.con.execute("insert into credit_log values ('2026-12-11', 'x', 5), ('2026-12-13', 'x', 3)")
        self.con.close()
        with redirect_stdout(StringIO()):
            s5.main()
        page = (self.data_dir / "report.html").read_text(encoding="utf-8")
        self.assertIn("Bộ dữ liệu &amp; thử", page)
        stats = json.loads((self.data_dir / "stats.json").read_text(encoding="utf-8"))
        self.assertEqual(stats["snapshot"]["credits_this_run"], 3)
        snap = json.loads((self.data_dir / "program_risk.json").read_text(encoding="utf-8"))
        self.assertEqual(snap["version"], 2)
        rec = snap["programs"][pk(1)]
        self.assertEqual((rec["control"]["q_keys"], rec["impact"]["v_direct"], rec["impact"]["v_status"],
                          rec["tier"], rec["assessment_status"]), (1, 10e6, "measured", "Đỏ", "assessed"))
        self.con = connect()


class TestParsers(unittest.TestCase):
    def test_token_account(self):
        data = bytes([1]) * 32 + bytes([2]) * 32 + struct.pack("<Q", 123) + b"\x00" * 93
        self.assertEqual(parse_token_account(data), (pk(1), pk(2), 123))

    def test_holders_and_portfolio(self):
        items = [{"owner": "o", "mint": "m", "value": 60_000, "address": "a1"},
                 {"owner": "o", "mint": "m", "value": 50_000, "address": "a2"},
                 {"owner": "p", "mint": "m", "value": 10, "address": "a3"}]
        self.assertEqual(merge_holder_items(items, 100_000), {("o", "m"): {"value": 110_000, "accounts": ["a1", "a2"]}})
        rows = portfolio_rows("o", {"native_balance": {"balance": 2, "token_price": 150, "value": 300},
                                    "tokens": [{"token_address": "m", "balance": 5, "token_price": 1, "value": 5},
                                               {"token_address": "z", "value": 0}]}, "s", None)
        self.assertEqual([(r[1], r[4]) for r in rows], [("SOL", 300.0), ("m", 5.0)])

    def test_squads_member_permissions(self):
        members = [bytes([i]) * 32 + bytes([mask]) for i, mask in ((1, 7), (2, 2), (3, 1))]
        data = (b"\x00" * 8 + b"\x01" * 32 + b"\x00" * 32 + struct.pack("<HI", 2, 0) + b"\x00" * 16
                + b"\x00" + b"\xff" + struct.pack("<I", 3) + b"".join(members))
        self.assertEqual(ms_v4_members(data), [(pk(1), 7), (pk(2), 2), (pk(3), 1)])

    def test_guard_layout(self):
        data = bytearray(273)
        data[:8] = GUARD_DISC
        data[48:80] = bytes([9]) * 32
        data[80:112] = bytes([4]) * 32
        data[112:144] = bytes([5]) * 32
        data[240], data[241] = 2, 1
        struct.pack_into("<qq", data, 242, 172_800, 86_400)
        g = parse_guard(bytes(data))
        self.assertEqual((g["operator"], g["guardians"], g["guardian_threshold"], g["operator_delay"],
                          g["guardian_delay"], g["mode"]), (pk(9), [pk(4), pk(5)], 1, 172_800, 86_400, 0))
        self.assertIsNone(parse_guard(b"\x00" * 273))

    def test_dao(self):
        tor = bytes([17]) + bytes([1]) * 32 + bytes([2]) * 32 + bytes([3]) * 32 + struct.pack("<Q", 500) + b"\x00" * 8
        self.assertEqual(parse_tor(tor), (pk(2), pk(3), 500))
        realm = bytearray(91)
        realm[0] = 16
        realm[1:33] = bytes([5]) * 32
        realm[49] = 0
        struct.pack_into("<Q", realm, 50, 5_000_000_000)
        realm[58] = 1
        realm[59:91] = bytes([6]) * 32
        self.assertEqual(parse_realm(bytes(realm)), (pk(5), pk(6), 0, 5_000_000_000))
        self.assertEqual(max_weight(1000, 0, 5_000_000_000), 500)
        deposits = {"a": 300, "b": 150, "c": 100, "d": 50}
        self.assertEqual(min_voters(deposits, 60, 500), ["a"])          # 300 >= 300
        self.assertEqual(min_voters(deposits, 80, 500), ["a", "b"])     # 450 >= 400
        self.assertIsNone(min_voters({"a": 10}, 60, 1000))              # phiếu nằm ngoài TokenOwnerRecord


if __name__ == "__main__":
    unittest.main()
