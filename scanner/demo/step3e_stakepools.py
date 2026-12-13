"""Bước 3e: quét các pool trong program stake pool dùng chung (SPL Stake Pool, Sanctum SPL).

Mỗi pool cho biết trên chain: số SOL đang giữ, mint của LST, khoá manager, khoá staker.
Nên V tính được trực tiếp (SOL × giá), không cần gán nhãn program. Chạy TRƯỚC step3c.
Credit: vài trang getProgramAccountsV2 cho mỗi program.
"""
import base64
import struct

import base58
import httpx
import pandas as pd

from solders.pubkey import Pubkey

from .db import connect
from .fetch import get_multiple
from .rpc import Helius
from .step4_ml import name_match, norm

STAKE_POOL_PROGRAMS = {
    "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy": "SPL Stake Pool",
    "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY": "Sanctum SPL (1 validator)",
    "SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn": "Sanctum SPL (nhiều validator)",
}
ACCOUNT_TYPE_STAKE_POOL = 1
HEADER = 282  # account_type .. last_update_epoch
MIN_SOL = 100  # bỏ pool quá nhỏ
SANCTUM_BUCKET = "sanctum-validator-lsts"
METAPLEX = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
LST_CATEGORIES = ("Liquid Staking", "Staking Pool", "Liquid Restaking")
GENERIC = {"the", "staked", "stake", "sol", "solana", "liquid", "staking", "pool", "validator"}  # pool Sanctum không khớp dự án nào -> gộp vào slug này


def pk(raw, o):
    return base58.b58encode(raw[o:o + 32]).decode()


def parse_pool(raw: bytes):
    if len(raw) < HEADER or raw[0] != ACCOUNT_TYPE_STAKE_POOL:
        return None
    return {
        "manager": pk(raw, 1), "staker": pk(raw, 33), "validator_list": pk(raw, 98),
        "pool_mint": pk(raw, 162),
        "total_lamports": struct.unpack_from("<Q", raw, 258)[0],
        "pool_token_supply": struct.unpack_from("<Q", raw, 266)[0],
    }


def metadata_pda(mint: str) -> str:
    prog = Pubkey.from_string(METAPLEX)
    return str(Pubkey.find_program_address([b"metadata", bytes(prog), bytes(Pubkey.from_string(mint))], prog)[0])


def parse_metadata(raw: bytes):
    """Metaplex Metadata: key(1) + update_authority(32) + mint(32) + name(string) + symbol(string)."""
    try:
        o = 65
        n = struct.unpack_from("<I", raw, o)[0]
        name = raw[o + 4:o + 4 + n].decode("utf-8", "ignore").strip("\x00 ")
        o += 4 + n
        n = struct.unpack_from("<I", raw, o)[0]
        symbol = raw[o + 4:o + 4 + n].decode("utf-8", "ignore").strip("\x00 ")
        return name, symbol
    except Exception:
        return None, None


def match_lst(name, protos, symbol=None):
    """Ghép tên LST với dự án staking: trùng tên, hoặc từ đầu tiên (đặc trưng) của tên dự án nằm trong tên LST."""
    ln = norm(name)
    if not ln:
        return None
    exact = [s_ for s_, pn in protos if name_match(ln, {norm(pn)}) >= 1.0]
    if len(exact) == 1:
        return exact[0]
    first = []
    for s_, pn in protos:
        w = next((t for t in pn.lower().split() if t not in GENERIC and len(t) >= 3), None)
        if w and (norm(w) in ln or (symbol and norm(w) in norm(symbol))):
            first.append(s_)
    return first[0] if len(first) == 1 else None


def scan(rpc, program):
    key, out = None, []
    flt = [{"memcmp": {"offset": 0, "bytes": base58.b58encode(bytes([ACCOUNT_TYPE_STAKE_POOL])).decode()}}]
    while True:
        cfg = {"encoding": "base64", "filters": flt, "dataSlice": {"offset": 0, "length": HEADER}, "limit": 1000}
        if key:
            cfg["paginationKey"] = key
        res = rpc.call("getProgramAccountsV2", [program, cfg])
        accounts = res.get("accounts", []) if isinstance(res, dict) else res
        out.extend(accounts)
        key = res.get("paginationKey") if isinstance(res, dict) else None
        if not key or not accounts:
            return out


def sol_price():
    r = httpx.get("https://coins.llama.fi/prices/current/coingecko:solana", timeout=60)
    return r.json()["coins"]["coingecko:solana"]["price"]


def main():
    con = connect()
    con.execute("""create table if not exists stake_pools (
        pool varchar primary key, program varchar, program_name varchar, manager varchar, staker varchar,
        validator_list varchar, pool_mint varchar, sol double, value_usd double, slug varchar, match_source varchar)""")
    rpc = Helius(con)
    price = sol_price()
    # Lưu ý: trường address của DefiLlama với dự án LST là token QUẢN TRỊ (JTO, JUP...), không phải LST -> không dùng
    lst_protos = con.execute("select slug, name from protocols where category in (select unnest(?))",
                             [list(LST_CATEGORIES)]).fetchall()
    # Chỉ tin adapter của dự án staking: sàn hay lending cũng liệt kê LST vì nhận nó làm tài sản thế chấp
    addr_slug = dict(con.execute("""select a.address, min(a.slug) from adapter_addresses a join protocols p using (slug)
        where p.category in (select unnest(?)) group by 1""", [list(LST_CATEGORIES)]).fetchall())
    lst_tvl = dict(con.execute("select slug, tvl_solana from protocols where category in (select unnest(?))",
                               [list(LST_CATEGORIES)]).fetchall())
    has_bucket = con.execute("select count(*) from protocols where slug = ?", [SANCTUM_BUCKET]).fetchone()[0] > 0

    rows = []
    for prog, name in STAKE_POOL_PROGRAMS.items():
        accs = scan(rpc, prog)
        kept = 0
        for a in accs:
            p = parse_pool(base64.b64decode(a["account"]["data"][0]))
            if not p:
                continue
            sol = p["total_lamports"] / 1e9
            if sol < MIN_SOL:
                continue
            slug, src = None, None
            if p["pool_mint"] in addr_slug:
                slug, src = addr_slug[p["pool_mint"]], "mint_adapter"
            elif a["pubkey"] in addr_slug:
                slug, src = addr_slug[a["pubkey"]], "pool_adapter"
            rows.append({"pool": a["pubkey"], "program": prog, "program_name": name, **p,
                         "sol": sol, "value_usd": sol * price, "slug": slug, "match_source": src})
            kept += 1
        print(f"{name}: {len(accs)} pool, giữ {kept} pool từ {MIN_SOL} SOL trở lên")
    df = pd.DataFrame(rows)
    # Tên/ký hiệu LST từ metadata on-chain (1 credit cho mỗi 100 mint), rồi ghép với tên dự án staking
    pdas = {m: metadata_pda(m) for m in df.pool_mint.unique()}
    accs = get_multiple(rpc, list(pdas.values()))
    meta = {m: parse_metadata(accs[a_]["data"]) if accs.get(a_) else (None, None) for m, a_ in pdas.items()}
    df["lst_name"] = df.pool_mint.map(lambda m: meta[m][0])
    df["lst_symbol"] = df.pool_mint.map(lambda m: meta[m][1])
    for i, r in df[df.slug.isna()].iterrows():
        s_ = match_lst(r.lst_name, lst_protos, r.lst_symbol)
        if s_:
            df.loc[i, ["slug", "match_source"]] = [s_, "ten_lst"]
    # Dự phòng: pool lớn chưa ghép -> dự án staking còn trống có TVL lệch không quá 15% (chỉ nhận khi duy nhất)
    for i, r in df[df.slug.isna()].sort_values("value_usd", ascending=False).iterrows():
        used = set(df.slug.dropna())
        near = [s_ for s_, t in lst_tvl.items()
                if s_ not in used and t and abs(t - r.value_usd) / t <= 0.15]
        if len(near) == 1:
            df.loc[i, ["slug", "match_source"]] = [near[0], "tvl_gan_bang"]
    sanctum = df.slug.isna() & df.program_name.str.startswith("Sanctum")
    if has_bucket:
        df.loc[sanctum, ["slug", "match_source"]] = [SANCTUM_BUCKET, "sanctum_mac_dinh"]
    con.execute("delete from stake_pools")
    con.execute("""insert into stake_pools select pool, program, program_name, manager, staker, validator_list,
                   pool_mint, sol, value_usd, slug, match_source from df""")
    tot = df.value_usd.sum()
    matched = df[df.slug.notna()].value_usd.sum()
    print(f"giá SOL: ${price:,.2f}; tổng giá trị trong pool: {tot / 1e9:.2f} tỷ USD; "
          f"gắn được dự án: {matched / 1e9:.2f} tỷ ({matched / tot:.0%})")
    top = df.sort_values("value_usd", ascending=False).head(10)
    for _, r in top.iterrows():
        print(f"  {str(r.slug or '?'):28s} {r.sol:>12,.0f} SOL  {str(r.lst_symbol or ''):10s} {r.program_name}")
    print(f"cách ghép: {df.match_source.fillna('chua_ghep').value_counts().to_dict()}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
