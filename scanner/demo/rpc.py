"""Client Helius RPC: giới hạn tốc độ, thử lại khi lỗi, đếm credit mọi lần gọi."""
import time

import httpx

from . import config
from .credits import CreditMeter


class Helius:
    def __init__(self, con, rps: float = 8.0):
        if not config.HELIUS_API_KEY:
            raise SystemExit("Chưa có HELIUS_API_KEY trong local/secrets/.env")
        self._url = f"https://mainnet.helius-rpc.com/?api-key={config.HELIUS_API_KEY}"
        self._client = httpx.Client(timeout=120)
        self.meter = CreditMeter(con)
        self._gap = 1.0 / rps
        self._last = 0.0

    def call(self, method: str, params: list):
        for attempt in range(5):
            self.meter.charge(method)
            wait = self._gap - (time.time() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            try:
                r = self._client.post(
                    self._url,
                    json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
                )
            except httpx.TransportError:
                time.sleep(2**attempt)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2**attempt)
                continue
            r.raise_for_status()
            body = r.json()
            if "error" in body:
                raise RuntimeError(f"{method} lỗi: {body['error']}")
            return body["result"]
        raise RuntimeError(f"{method}: thử lại 5 lần vẫn lỗi")
