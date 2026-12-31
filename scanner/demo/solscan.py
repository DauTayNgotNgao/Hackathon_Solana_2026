"""Client Solscan Pro API v2: đếm CU mỗi lượt (100 CU), dừng ở ngưỡng, lưu cache trong DuckDB.

Key đọc từ SOLSCAN_API_KEY trong local/secrets/.env, gửi qua header `token`. Không in key ra màn hình.
Endpoint không có trong gói (vd. account/metadata với gói Lite) -> SolscanUnavailable; bên gọi bỏ qua.
"""
import json
import time
from datetime import datetime, timedelta

import httpx

from . import config
from .guards import LimitReached

BASE = "https://pro-api.solscan.io/v2.0"
CU_PER_CALL = 100


class SolscanUnavailable(RuntimeError):
    """Endpoint không dùng được với key hiện tại (401/403) hoặc chưa có key."""


def cu_this_month(con) -> int:
    now = datetime.now()
    return con.execute("select coalesce(sum(cu), 0) from solscan_log where year(ts) = ? and month(ts) = ?",
                       [now.year, now.month]).fetchone()[0]


class Solscan:
    def __init__(self, con, client=None):
        if not config.SOLSCAN_API_KEY and client is None:
            raise SolscanUnavailable("Chưa có SOLSCAN_API_KEY trong local/secrets/.env")
        self.con = con
        self._client = client or httpx.Client(timeout=60, headers={"token": config.SOLSCAN_API_KEY})
        self.used = cu_this_month(con)
        self.cap = config.SOLSCAN_MONTHLY_CU * config.SOLSCAN_STOP_AT_PERCENT // 100
        self._gap = 60.0 / max(config.SOLSCAN_RPM, 1)
        self._last = 0.0
        self.denied = set()

    def get(self, endpoint: str, params: dict, ttl_hours: float = 20):
        """Trả `data` của phản hồi. Dùng cache nếu còn mới (không tốn CU)."""
        key = endpoint + "?" + json.dumps(params, sort_keys=True)
        row = self.con.execute("select body, fetched_at from solscan_cache where k = ?", [key]).fetchone()
        if row and row[1] >= datetime.now() - timedelta(hours=ttl_hours):
            return json.loads(row[0])
        if endpoint in self.denied:
            raise SolscanUnavailable(endpoint)
        for attempt in range(5):
            if self.used + CU_PER_CALL > self.cap:
                raise LimitReached(f"Solscan: đã dùng {self.used} CU tháng này, chạm ngưỡng {self.cap}")
            wait = self._gap - (time.time() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            try:
                r = self._client.get(f"{BASE}/{endpoint}", params=params)
            except httpx.TransportError:
                time.sleep(2 ** attempt)
                continue
            self.used += CU_PER_CALL
            self.con.execute("insert into solscan_log values (?, ?, ?)", [datetime.now(), endpoint, CU_PER_CALL])
            if r.status_code in (401, 403):
                self.denied.add(endpoint)
                raise SolscanUnavailable(f"{endpoint}: HTTP {r.status_code} (gói không có endpoint này?)")
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 ** attempt)
                continue
            if r.status_code == 400:
                return None  # địa chỉ không hợp lệ với endpoint này
            r.raise_for_status()
            body = r.json()
            if not body.get("success", True):
                return None
            data = body.get("data")
            self.con.execute("insert or replace into solscan_cache values (?, ?, ?)",
                             [key, json.dumps(data), datetime.now()])
            return data
        raise RuntimeError(f"Solscan {endpoint}: thử lại 5 lần vẫn lỗi")

    # ----- các endpoint dùng trong scanner -----
    def token_holders(self, mint, page=1, from_value=None):
        p = {"address": mint, "page": page, "page_size": 40}
        if from_value:
            p["from_value"] = from_value
        data = self.get("token/holders", p) or {}
        return data.get("items") or []

    def portfolio(self, owner):
        return self.get("account/portfolio", {"address": owner}) or {}

    def token_meta(self, mint):
        return self.get("token/meta", {"address": mint}, ttl_hours=6) or {}

    def account_detail(self, address):
        return self.get("account/detail", {"address": address}) or {}

    def account_label(self, address):
        """Nhãn ví của Solscan (chỉ gói Level 2 trở lên). None nếu không có hoặc gói không hỗ trợ."""
        try:
            data = self.get("account/metadata", {"address": address}, ttl_hours=24 * 7) or {}
        except SolscanUnavailable:
            return None
        return data.get("account_label") or None
