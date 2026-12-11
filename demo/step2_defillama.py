"""Bước 2: lấy 100 dự án Solana có TVL cao nhất từ DefiLlama và trích địa chỉ trong adapter của chúng.

Không tốn credit Helius. Chạy: .venv\\Scripts\\python -m demo.step2_defillama
"""
import re
import zipfile
from datetime import datetime

import base58
import httpx
import pandas as pd

from . import config
from .db import connect

PROTOCOLS_URL = "https://api.llama.fi/protocols"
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
    con.execute("insert or replace into run_meta values ('defillama_time', ?)",
                [datetime.now().isoformat(timespec="seconds")])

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
        "description": (p.get("description") or "")[:500],
    } for p in top])
    con.execute("delete from protocols")  # bỏ dự án của lần chạy trước (TOP_PROTOCOLS khác, đã rớt khỏi top)
    con.execute("insert or replace into protocols "
                "select slug, name, category, url, github, module, tvl_solana, now(), token_mint, description from df")
    print(f"dự án: {len(df)}; tổng TVL Solana: {df.tvl_solana.sum() / 1e9:.2f} tỷ USD")

    rows = []
    for repo, branch in (("DefiLlama-Adapters", "main"), ("dimension-adapters", "master")):
        rows += scan_repo(client, repo, branch, top)
    df2 = pd.DataFrame(rows, columns=["slug", "address", "source_file"]).drop_duplicates(["slug", "address"])
    con.execute("delete from adapter_addresses")
    con.execute("insert into adapter_addresses select * from df2")
    print(f"địa chỉ trích từ adapter: {len(df2)} (từ {df2.slug.nunique()} dự án)")
    by_repo = df2.source_file.str.split("/").str[0].value_counts().to_dict()
    print(f"theo repo: {by_repo}")
    none = sorted(set(p["slug"] for p in top) - set(df2.slug))
    print(f"không tìm thấy địa chỉ cho {len(none)} dự án: {', '.join(none)}")


def scan_repo(client, repo, branch, top):
    """Tải zip của repo (vài MB), đọc file liên quan tới 100 dự án, rồi xoá zip để tiết kiệm ổ đĩa."""
    url = f"https://codeload.github.com/DefiLlama/{repo}/zip/refs/heads/{branch}"
    tmp = config.DATA_DIR / f"{repo}.zip"
    with client.stream("GET", url) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_bytes():
                f.write(chunk)
    rows = []
    try:
        with zipfile.ZipFile(tmp) as z:
            names = [n for n in z.namelist() if n.endswith((".js", ".ts", ".json"))]
            for p in top:
                keys = {p["slug"]}
                if p.get("module") and p["module"] != "dummy.js":
                    keys.add(p["module"].split("/")[0].rsplit(".", 1)[0])
                for n in names:
                    parts = n.split("/")[1:]  # bỏ thư mục gốc của zip
                    if repo == "DefiLlama-Adapters" and (len(parts) < 2 or parts[0] != "projects"):
                        continue
                    comps = {c.rsplit(".", 1)[0] for c in parts}
                    if comps & keys:
                        text = z.read(n).decode("utf-8", "ignore")
                        for addr in extract_addresses(text):
                            rows.append((p["slug"], addr, f"{repo}/" + "/".join(parts)))
    finally:
        tmp.unlink(missing_ok=True)
    return rows


if __name__ == "__main__":
    main()
