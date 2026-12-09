"""Bước 2: lấy 100 dự án Solana có TVL cao nhất từ DefiLlama và trích địa chỉ trong adapter của chúng.

Không tốn credit Helius. Chạy: .venv\\Scripts\\python -m demo.step2_defillama
"""
import re
import time

import base58
import httpx
import pandas as pd

from . import config
from .db import connect

PROTOCOLS_URL = "https://api.llama.fi/protocols"
ADAPTER_RAW = "https://raw.githubusercontent.com/DefiLlama/DefiLlama-Adapters/main/projects/{module}"
SKIP_CATEGORIES = {"CEX", "Chain"}
# Program hệ thống và mint phổ biến: không phải bằng chứng cho riêng dự án nào
CORE = {
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "ComputeBudget111111111111111111111111111111",
    "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    "BPFLoaderUpgradeab1e11111111111111111111111",
}
ADDR_RE = re.compile(r"""["'`]([1-9A-HJ-NP-Za-km-z]{32,44})["'`]""")


def solana_tvl(p: dict) -> float:
    return float((p.get("chainTvls") or {}).get("Solana") or 0)


def extract_addresses(source: str) -> set[str]:
    found = set()
    for m in ADDR_RE.finditer(source):
        s = m.group(1)
        try:
            if len(base58.b58decode(s)) == 32 and s not in CORE:
                found.add(s)
        except ValueError:
            pass
    return found


def main():
    con = connect()
    client = httpx.Client(timeout=120, follow_redirects=True)

    protocols = client.get(PROTOCOLS_URL).json()
    sol = [p for p in protocols
           if "Solana" in (p.get("chains") or []) and p.get("category") not in SKIP_CATEGORIES]
    top = sorted(sol, key=solana_tvl, reverse=True)[: config.TOP_PROTOCOLS]
    df = pd.DataFrame([{
        "slug": p.get("slug"), "name": p.get("name"), "category": p.get("category"),
        "url": p.get("url"), "github": ",".join(p.get("github") or []),
        "module": p.get("module"), "tvl_solana": solana_tvl(p),
        "token_mint": (p.get("address") or "").split("solana:", 1)[1]
        if str(p.get("address") or "").startswith("solana:") else None,
    } for p in top])
    con.execute("insert or replace into protocols "
                "select slug, name, category, url, github, module, tvl_solana, now(), token_mint from df")
    print(f"dự án: {len(df)}; tổng TVL Solana: {df.tvl_solana.sum() / 1e9:.2f} tỷ USD")

    rows, missing = [], []
    for p in top:
        module = p.get("module")
        if not module or module == "dummy.js":
            missing.append(p.get("slug"))
            continue
        r = client.get(ADAPTER_RAW.format(module=module))
        if r.status_code != 200:
            missing.append(p.get("slug"))
            continue
        for addr in extract_addresses(r.text):
            rows.append((p["slug"], addr, module))
        time.sleep(0.2)
    df2 = pd.DataFrame(rows, columns=["slug", "address", "source_file"]).drop_duplicates(["slug", "address"])
    con.execute("insert or replace into adapter_addresses select * from df2")
    print(f"địa chỉ trích từ adapter: {len(df2)} (từ {df2.slug.nunique()} dự án)")
    if missing:
        print(f"không đọc được adapter cho {len(missing)} dự án: {', '.join(missing)}")
    empty = sorted(set(p["slug"] for p in top) - set(df2.slug) - set(missing))
    if empty:
        print(f"đọc được adapter nhưng không có địa chỉ: {len(empty)} dự án: {', '.join(empty)}")


if __name__ == "__main__":
    main()
