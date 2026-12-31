"""Mô hình khoá Ed25519 và công thức Risk mới (specs/scanner/spec.md, AC20–AC27)."""
import unittest

from demo.keygraph import (AnyOf, Delay, Key, Never, Row, Threshold, Unknown, cost, exposure_curve, keys_needed,
                           risk_score, satisfied, single_key_values, tier)


def ms(m, *names, executors=()):
    return Threshold(m, tuple(Key(n) for n in names), executors)


class TestCost(unittest.TestCase):
    def test_ac20_single_key_needs_one(self):
        self.assertEqual(cost(Key("a")).n(), 1)

    def test_ac20_multisig_needs_threshold_keys(self):
        self.assertEqual(cost(ms(3, "a", "b", "c", "d", "e")).n(), 3)

    def test_ac21_shared_member_counted_once(self):
        # vault cần 2/3 của hai multisig con có chung thành viên x: chỉ cần phá x, y
        inner1, inner2 = ms(2, "x", "y", "z"), ms(2, "x", "y", "w")
        self.assertEqual(cost(Threshold(2, (inner1, inner2))).n(), 2)

    def test_ac22_config_authority_is_alternative_path(self):
        c = cost(AnyOf((ms(4, "a", "b", "c", "d", "e", "f", "g"), Key("ca"))))
        self.assertEqual((c.n(), c.keys), (1, frozenset({"ca"})))

    def test_ac23_squads_needs_an_executor(self):
        # 2/3, chỉ "c" có quyền thực thi: phải phá c + một người nữa
        c = cost(ms(2, "a", "b", "c", executors=(2,)))
        self.assertEqual(c.n(), 2)
        self.assertIn("c", c.keys)
        # 1/3 nhưng thành viên rẻ nhất không thực thi được -> vẫn chỉ cần người thực thi
        self.assertEqual(cost(ms(1, "a", "b", "c", executors=(2,))).keys, frozenset({"c"}))

    def test_ac24_falcon_guardian_blocks_path(self):
        guard = AnyOf((Never("guard_falcon_cancel"), Threshold(1, (Never("falcon"),))))
        self.assertEqual(cost(guard).status, "never")

    def test_unknown_is_not_safe(self):
        self.assertEqual(cost(Unknown("x")).status, "unknown")
        self.assertEqual(cost(Threshold(2, (Key("a"), Unknown("x")))).status, "unknown")
        c = cost(AnyOf((Key("a"), Unknown("x"))))
        self.assertEqual((c.status, c.partial), ("ok", True))

    def test_delay_accumulates(self):
        self.assertEqual(cost(Delay(Delay(Key("a"), 100), 50)).delay, 150)

    def test_broken_keys_reduce_cost(self):
        self.assertEqual(cost(ms(3, "a", "b", "c", "d"), frozenset({"a", "b"})).n(frozenset({"a", "b"})), 1)
        self.assertTrue(satisfied(ms(2, "a", "b", "c"), frozenset({"a", "c"})))


class TestExposure(unittest.TestCase):
    def setUp(self):
        # Protocol: vault lớn sau multisig 3/5, vault nhỏ và mint sau một ví, program không giữ tiền sau ví khác
        self.values = {"vault_big": 90e6, "vault_small": 10e6}
        self.rows = [
            Row(ms(3, "m1", "m2", "m3", "m4", "m5"), frozenset({"vault_big"})),
            Row(Key("hot"), frozenset({"vault_small"})),
            Row(Key("other"), frozenset()),  # program phụ thuộc Ed25519 nhưng không giữ tài sản
        ]

    def test_ac25_curve_counts_keys(self):
        curve, _ = exposure_curve(self.rows, self.values, max_k=5)
        self.assertEqual(curve[1], 10e6)   # một khoá chỉ lấy được vault nhỏ
        self.assertEqual(curve[3], 90e6)   # 3 khoá: lấy vault lớn
        self.assertEqual(curve[4], 100e6)
        self.assertEqual(keys_needed(curve, 50e6), 3)

    def test_ac26_each_asset_once(self):
        rows = self.rows + [Row(Key("hot"), frozenset({"vault_small"}))]  # hai quyền cùng chạm một vault
        self.assertEqual(exposure_curve(rows, self.values, max_k=1)[0][1], 10e6)

    def test_single_key_values(self):
        s = single_key_values(self.rows, self.values)
        self.assertEqual(s["hot"][0], 10e6)
        self.assertEqual(s["m1"][0], 0)
        self.assertNotIn("other", {k for k, v in s.items() if v[0] > 0})


class TestScore(unittest.TestCase):
    def test_ac27_risk_per_key(self):
        self.assertEqual(risk_score(5e6, 1), 5e6)
        self.assertAlmostEqual(risk_score(6e6, 3), 2e6)
        self.assertEqual(risk_score(5e6, 3, k_pq=0), 0.0)
        self.assertIsNone(risk_score(None, 1))
        self.assertIsNone(risk_score(5e6, None))

    def test_ac13_time_lock_boundary(self):
        self.assertEqual(tier(5e6, 86_399), "Đỏ")
        self.assertEqual(tier(5e6, 86_400), "Vàng")
        self.assertEqual(tier(None), "Chưa xác định")
        self.assertEqual(tier(None, status="never"), "Thấp")
        self.assertEqual(tier(0.0), "Thấp")


if __name__ == "__main__":
    unittest.main()
