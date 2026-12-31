"""Case study Raydium / Orca: đo vault, kiểm chứng, báo cáo (không gọi mạng)."""
from contextlib import redirect_stdout
from io import StringIO
import struct
import unittest

import base58
from solders.pubkey import Pubkey

from demo import case_report
from demo import step5_report as s5
from demo.security_txt import BEGIN, END, match_slug, parse
from demo.step3l_solscan import compare
from demo.step3m_vaults import owner_evidence, parse_pairs, pda
from demo.validate_case import coverage_status, decode_authority
from tests.test_scanner_v2 import USDC, DbCase, pk, wallet

AMM = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"
WHIRL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"


class TestHelpers(unittest.TestCase):
    def test_parse_pairs_whirlpool_layout(self):
        lo = 101
        data = bytearray(245 - lo)
        data[101 - lo:133 - lo] = bytes([1]) * 32   # mint a
        data[133 - lo:165 - lo] = bytes([2]) * 32   # vault a
        data[181 - lo:213 - lo] = bytes([3]) * 32   # mint b
        data[213 - lo:245 - lo] = bytes([4]) * 32   # vault b
        self.assertEqual(parse_pairs(bytes(data), lo, [(101, 133), (181, 213)]),
                         [(pk(1), pk(2)), (pk(3), pk(4))])

    def test_owner_evidence(self):
        pool = pk(9)
        self.assertEqual(owner_evidence(pool, pool, WHIRL), "owner_is_pool_account")
        derived = pda([bytes(Pubkey.from_string(pool))], WHIRL)
        self.assertEqual(owner_evidence(derived, pool, WHIRL), "owner_is_pda_of_pool")
        self.assertIsNone(owner_evidence(wallet(3), pool, WHIRL))

    def test_amm_authority_is_known_address(self):
        # PDA "amm authority" của Raydium AMM v4 (địa chỉ công khai 5Q544f…)
        self.assertEqual(pda([b"amm authority"], AMM), "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1")

    def test_authority_decode(self):
        raw = struct.pack("<IQ", 3, 123) + b"\x01" + bytes([5]) * 32
        self.assertEqual(decode_authority(raw), (True, pk(5)))
        self.assertEqual(decode_authority(struct.pack("<IQ", 3, 1) + b"\x00" + b"\x00" * 32), (True, None))

    def test_coverage_thresholds(self):
        self.assertEqual(coverage_status(90, 100)[1], "measured")
        self.assertEqual(coverage_status(50, 100)[1], "partial")
        self.assertEqual(coverage_status(120, 100)[1], "loi_tren_110")
        self.assertEqual(coverage_status(1, None)[1], "khong_co_tvl")

    def test_security_txt(self):
        elf = b"junk" + BEGIN + b"name\x00Whirlpools\x00project_url\x00https://www.orca.so\x00contacts\x00x\x00" + END
        sec = parse(elf)
        self.assertEqual(sec["name"], "Whirlpools")
        self.assertEqual(match_slug(sec, [("orca-dex", "https://www.orca.so"), ("raydium-amm", "https://raydium.io")]),
                         "orca-dex")
        self.assertIsNone(parse(b"no security txt"))

    def test_solscan_compare(self):
        self.assertEqual(compare(1_000_000, 1_020_000)[1], "khop")
        self.assertEqual(compare(1_000_000, 1_200_000)[1], "lech")
        self.assertEqual(compare(1_000, 1_500)[1], "khop")  # lệch nhỏ hơn 10.000 USD
        self.assertEqual(compare(1_000, None)[1], "solscan_thieu")


class TestCaseEndToEnd(DbCase):
    def test_case_report_page(self):
        V, MS = pk(30), pk(31)
        self.squads(V, MS, 3, [wallet(i) for i in range(40, 44)])
        self.program(AMM, V, "raydium-amm", 100e6)
        self.con.execute("insert into vaults values (?, ?, 'raydium', ?, ?, 0, 6, 1, ?, 'authority_pda', 'x', 7, now())",
                         [pk(60), AMM, pk(61), USDC, 90e6])
        self.con.execute("insert into vault_runs values (?, 'raydium', 'authority', null, 1, 1, 90e6, 0, 0, 7, 9, now(), "
                         "null)", [AMM])
        self.con.execute("insert or replace into run_meta values ('vault_time', '2026-12-31T10:00:00')")
        self.con.close()
        with redirect_stdout(StringIO()):
            s5.main()
            case_report.main()
        page = (self.data_dir / "cases" / "raydium.html").read_text(encoding="utf-8")
        self.assertIn("Squads v4 3/4", page)
        self.assertIn("$90.0 triệu", page)
        self.assertIn("90% TVL", page)
        self.assertIn("chưa được audit", page)
        rows = s5.pd.read_csv(self.data_dir / "risk_scores.csv", encoding="utf-8-sig")
        r = rows[(rows.target == AMM) & (rows.authority_type == "upgrade")].iloc[0]
        self.assertEqual((r.v_direct, r.v_status, r.q_keys, r.tier), (90e6, "measured", 3, "Đỏ"))
        self.con = s5.connect()


if __name__ == "__main__":
    unittest.main()
