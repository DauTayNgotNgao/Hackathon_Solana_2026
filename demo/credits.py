"""Đếm credit Helius theo bảng giá của gói Free; dừng ở STOP_AT_PERCENT.

Chỉ đếm lượt gọi từ chính code này. Nếu key còn dùng ở nơi khác thì xem thêm dashboard Helius.
"""
from . import config
from .guards import LimitReached

COSTS = {
    "getProgramAccountsV2": 1,
    "getMultipleAccounts": 1,
    "getAccountInfo": 1,
    "getSignaturesForAddress": 1,
    "getTransaction": 1,
    "getBlock": 1,
}
BLOCKED = {
    "getProgramAccounts": "tốn 10 credit; dùng getProgramAccountsV2",
}


class CreditMeter:
    def __init__(self, con):
        self.con = con
        self.used = con.execute(
            "select coalesce(sum(credits), 0) from credit_log "
            "where date_trunc('month', ts) = date_trunc('month', now())"
        ).fetchone()[0]
        self.cap = config.MONTHLY_CREDIT_LIMIT * config.STOP_AT_PERCENT // 100

    def charge(self, method: str) -> None:
        if method in BLOCKED:
            raise ValueError(f"Không dùng {method}: {BLOCKED[method]}")
        cost = COSTS.get(method, 1)
        if self.used + cost > self.cap:
            raise LimitReached(f"Đã dùng {self.used} credit tháng này, chạm ngưỡng {self.cap}")
        self.used += cost
        self.con.execute("insert into credit_log values (now(), ?, ?)", [method, cost])
