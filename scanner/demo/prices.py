"""Giá token theo USD: DefiLlama coins API (miễn phí), thiếu thì Solscan token/meta. Ghi bảng `prices`."""
from datetime import datetime

import httpx

LLAMA = "https://coins.llama.fi/prices/current/"
SOL_MINT = "So11111111111111111111111111111111111111112"
# Token có nhiều tiền nhất trên Solana: tìm vault qua top holder. Thêm bằng CUSTODY_EXTRA_MINTS (phân cách dấu phẩy).
MAJOR_MINTS = {
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USDC",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "USDT",
    SOL_MINT: "wSOL",
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn": "JitoSOL",
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So": "mSOL",
    "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1": "bSOL",
    "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v": "JupSOL",
    "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": "INF",
    "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": "JLP",
    "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij": "cbBTC",
    "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "WBTC",
    "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH",
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
    "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA": "USDS",
    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": "JUP",
    "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL": "JTO",
    "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
    "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE": "ORCA",
}


def llama_prices(mints, client=None, batch=80):
    """mint -> (price, symbol, decimals). Bỏ giá có confidence < 0,9 (DefiLlama tự đánh giá)."""
    client = client or httpx.Client(timeout=60)
    out = {}
    mints = list(dict.fromkeys(mints))
    for i in range(0, len(mints), batch):
        chunk = mints[i:i + batch]
        try:
            r = client.get(LLAMA + ",".join(f"solana:{m}" for m in chunk))
            r.raise_for_status()
            coins = r.json().get("coins", {})
        except (httpx.HTTPError, ValueError):
            continue
        for m in chunk:
            c = coins.get(f"solana:{m}")
            if c and c.get("price") is not None and (c.get("confidence") is None or c["confidence"] >= 0.9):
                out[m] = (float(c["price"]), c.get("symbol"), c.get("decimals"))
    return out


def ensure_prices(con, mints, solscan=None, client=None):
    """Điền giá còn thiếu vào bảng prices; trả về dict mint -> (price, decimals)."""
    have = {m: (p, d) for m, p, d in con.execute(
        "select mint, price_usd, decimals from prices where fetched_at >= now() - interval 12 hour").fetchall()}
    need = [m for m in dict.fromkeys(mints) if m not in have]
    rows = []
    for m, (p, sym, dec) in llama_prices(need, client).items():
        rows.append((m, p, sym, dec, "defillama", datetime.now()))
        have[m] = (p, dec)
    if solscan is not None:
        for m in need:
            if m in have:
                continue
            meta = solscan.token_meta(m)
            if meta.get("price") is not None:
                rows.append((m, float(meta["price"]), meta.get("symbol"), meta.get("decimals"), "solscan",
                             datetime.now()))
                have[m] = (float(meta["price"]), meta.get("decimals"))
    if rows:
        con.executemany("insert or replace into prices values (?, ?, ?, ?, ?, ?)", rows)
    return have
