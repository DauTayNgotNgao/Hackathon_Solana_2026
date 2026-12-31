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

from demo.db import connect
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
