"""Bước 3d: đọc quyền trên token (mint, freeze, permanent delegate, transfer hook) và giá.

Nguồn mint: token của 100 dự án (trường address trên DefiLlama) và mint nằm trong adapter.
Giá lấy từ API miễn phí coins.llama.fi. Chạy TRƯỚC step3c để khoá của mint cũng được phân loại.
"""
import struct
import time

import base58
import httpx
import pandas as pd

from .db import connect
from .fetch import get_multiple
from .rpc import Helius

TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
EXT_PERMANENT_DELEGATE = 12
EXT_TRANSFER_HOOK = 14


def _opt_pubkey(data, o):
    tag = struct.unpack_from("<I", data, o)[0]
    return base58.b58encode(data[o + 4:o + 36]).decode() if tag == 1 else None


def parse_mint(data: bytes, owner: str):
    if len(data) < 82:
        return None
    if owner == TOKEN and len(data) != 82:
        return None
    if owner == TOKEN_2022 and len(data) > 82 and (len(data) < 166 or data[165] != 1):
        return None  # không phải mint
    r = {
        "mint_authority": _opt_pubkey(data, 0),
        "supply": struct.unpack_from("<Q", data, 36)[0],
        "decimals": data[44],
        "freeze_authority": _opt_pubkey(data, 46),
        "permanent_delegate": None, "transfer_hook_program": None,
    }
    o = 166
    while owner == TOKEN_2022 and o + 4 <= len(data):
        etype, elen = struct.unpack_from("<HH", data, o)
        val = data[o + 4:o + 4 + elen]
        if etype == EXT_PERMANENT_DELEGATE and elen >= 32 and any(val[:32]):
            r["permanent_delegate"] = base58.b58encode(val[:32]).decode()
        if etype == EXT_TRANSFER_HOOK and elen >= 64 and any(val[32:64]):
            r["transfer_hook_program"] = base58.b58encode(val[32:64]).decode()
        if etype == 0 and elen == 0:
            break
        o += 4 + elen
    return r


def prices(mints):
    out, client = {}, httpx.Client(timeout=60)
    for i in range(0, len(mints), 50):
        ids = ",".join(f"solana:{m}" for m in mints[i:i + 50])
        r = client.get(f"https://coins.llama.fi/prices/current/{ids}")
        if r.status_code == 200:
            for k, v in r.json().get("coins", {}).items():
                out[k.split(":", 1)[1]] = v.get("price")
        time.sleep(0.3)
    return out


def main():
    con = connect()
    rpc = Helius(con)
    # Mint của chính dự án = trường address trên DefiLlama. Mint chỉ nằm trong adapter là token dự án đang
    # giữ hoặc dùng (vd. USDC, USD1), KHÔNG phải của dự án: ghi vào listed_by, để slug trống.
    own = dict(con.execute("select token_mint, slug from protocols where token_mint is not null").fetchall())
    listed = {}
    for m, s in con.execute("""select a.address, a.slug from adapter_addresses a
            join address_info i on i.address = a.address where i.owner in (?, ?)""", [TOKEN, TOKEN_2022]).fetchall():
        listed.setdefault(m, s)
    accs = get_multiple(rpc, list(dict.fromkeys(list(own) + list(listed))))
    rows = []
    for m, acc in accs.items():
        if not acc or acc["owner"] not in (TOKEN, TOKEN_2022):
            continue
        r = parse_mint(acc["data"], acc["owner"])
        if r:
            rows.append({"mint": m, "slug": own.get(m), "listed_by": None if m in own else listed.get(m),
                         "token_program": acc["owner"], **r})
    px = prices([r["mint"] for r in rows])
    for r in rows:
        r["price_usd"] = px.get(r["mint"])
        r["mcap_usd"] = r["supply"] / 10 ** r["decimals"] * r["price_usd"] if r["price_usd"] else None
    cols = ["mint", "slug", "token_program", "mint_authority", "freeze_authority", "permanent_delegate",
            "transfer_hook_program", "supply", "decimals", "price_usd", "mcap_usd", "listed_by"]
    df = pd.DataFrame(rows, columns=cols)
    con.execute("delete from mints")
    con.execute(f"insert into mints ({', '.join(cols)}) select {', '.join(cols)} from df")
    print(f"mint đọc được: {len(df)}; có giá: {df.price_usd.notna().sum()}; "
          f"còn mint authority: {df.mint_authority.notna().sum()}; "
          f"có permanent delegate: {df.permanent_delegate.notna().sum()}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
