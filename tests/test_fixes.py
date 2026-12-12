"""Test cho các việc sửa ở Phần 1 (không gọi mạng, không cần Helius key).
Chạy: python -m unittest discover -s tests -v
"""
import struct
import unittest

import base58
from solders.pubkey import Pubkey

from demo import step5_report as s5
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
        P1, P2, VAULT, PDA1, PDA2, W, VAULT2, MS2 = (pk(i) for i in range(11, 19))
        con.executemany("insert into programs values (?, ?, now())", [(P1, "pd1"), (P2, "pd2")])
        con.executemany("insert into programdata values (?, 0, ?, now())", [("pd1", VAULT), ("pd2", None)])
        con.executemany("insert into keys values (?, ?, ?, ?, ?, ?, ?)", [
            (PDA1, "pda_unknown", P1, None, None, None, None), (PDA2, "pda_unknown", P2, None, None, None, None),
            (VAULT, "squads_v4", SQUADS_V4, "MS1", 3, 5, 0), (VAULT2, "squads_v4", SQUADS_V4, MS2, 3, 5, 172_800)])
        con.executemany("insert into squads_multisig values (?, ?, ?, ?, ?, ?)",
                        [("MS1", 3, 5, 0, "", None), (MS2, 3, 5, 172_800, "", W)])
        con.executemany("insert into pda_controllers values (?, ?, 'owner')", [(PDA1, P1), (PDA2, P2)])
        r = s5.make_resolver(con)
        self.assertEqual(r(PDA1)["structure"], s5.MS)
        self.assertIn("Squads v4 3/5", r(PDA1)["detail"])
        self.assertIn("PDA của", r(PDA1)["chain"])
        self.assertEqual(r(PDA2)["structure"], s5.PDA_IMMUTABLE)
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
