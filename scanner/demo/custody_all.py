"""Tuỳ chọn (không nằm trong case study): đo tài sản thật đang nằm trong vault, theo từng chủ (owner) và từng token.

V của một quyền không còn là TVL cả dự án: nó là tổng tài sản mà quyền đó với tới được (step5). Bước này
đo phần nền: ai đang giữ bao nhiêu.

Nguồn (mỗi cặp owner, mint ghi một lần, nên không cộng chồng):
1. Token account có trong adapter TVL của DefiLlama: đọc on-chain bằng getMultipleAccounts (mint, owner, số dư).
2. Top holder của các token lớn (Solscan token/holders): token account kèm owner và giá trị USD.
3. Toàn bộ danh mục của từng owner đã thấy (Solscan account/portfolio): mọi token + SOL, thay cho 1 và 2.
Không có key Solscan thì chỉ dùng 1, giá lấy từ DefiLlama.

Owner là ví thường (on-curve) chỉ giữ lại khi có trong adapter của một dự án (ví kho của dự án); ví sàn, ví cá
nhân trong top holder bị bỏ. Owner là PDA: account do program khác System sở hữu -> program đó điều khiển;
còn lại ghi vào `pda_candidates` để step3j lần theo giao dịch.
Credit Helius: ~1 credit / 100 account. Solscan: 100 CU / lượt.
"""
import os
import struct
from datetime import datetime

import base58
from solders.pubkey import Pubkey

from .db import connect
from .fetch import get_multiple, is_pubkey
from .prices import MAJOR_MINTS, ensure_prices
from .rpc import Helius
from .solscan import Solscan, SolscanUnavailable

TOKEN_PROGRAMS = {"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
SYSTEM = "11111111111111111111111111111111"
MIN_USD = float(os.getenv("CUSTODY_MIN_USD", "100000"))
HOLDER_PAGES = int(os.getenv("CUSTODY_HOLDER_PAGES", "10"))
TOP_MINTS = int(os.getenv("CUSTODY_TOP_MINTS", "60"))
MAX_OWNERS = int(os.getenv("CUSTODY_MAX_OWNERS", "1500"))


def parse_token_account(data: bytes):
    """SPL Token / Token-2022 account: mint 0..32, owner 32..64, amount u64 64..72."""
    if len(data) < 72:
        return None
    return (base58.b58encode(data[0:32]).decode(), base58.b58encode(data[32:64]).decode(),
            struct.unpack_from("<Q", data, 64)[0])


def on_curve(address: str) -> bool:
    return Pubkey.from_string(address).is_on_curve()


def portfolio_rows(owner, data, slug_hint, now):
    """Phản hồi account/portfolio -> các dòng custody (owner, mint, amount, price, value, ...)."""
    rows = []
    nb = data.get("native_balance") or {}
    if nb.get("value"):
        rows.append((owner, "SOL", nb.get("balance"), nb.get("token_price"), float(nb["value"]),
                     "solscan_portfolio", slug_hint, None, now))
    for t in data.get("tokens") or []:
        if t.get("value") and t.get("token_address"):
            rows.append((owner, t["token_address"], t.get("balance"), t.get("token_price"), float(t["value"]),
                         "solscan_portfolio", slug_hint, None, now))
    return rows


def merge_holder_items(items, min_usd):
    """Gộp các token account cùng (owner, mint) từ token/holders."""
    agg = {}
    for it in items:
        if not it.get("owner") or (it.get("value") or 0) <= 0:
            continue
        k = (it["owner"], it["mint"])
        a = agg.setdefault(k, {"value": 0.0, "accounts": []})
        a["value"] += float(it["value"])
        a["accounts"].append(it.get("address"))
    return {k: v for k, v in agg.items() if v["value"] >= min_usd}


def main():
    con = connect()
    rpc = Helius(con)
    now = datetime.now()
    try:
        sc = Solscan(con)
    except SolscanUnavailable as e:
        print(f"[Solscan] {e}: chỉ dùng token account trong adapter + giá DefiLlama")
        sc = None

    hint = {}       # owner -> slug của adapter
    rows = {}       # (owner, mint) -> dòng custody

    # 1. Token account trong adapter TVL
    tok = con.execute("""select a.slug, a.address from adapter_addresses a join address_info i using (address)
                         where i.owner in (select unnest(?))""", [sorted(TOKEN_PROGRAMS)]).fetchall()
    accs = get_multiple(rpc, [a for _, a in tok], data_slice={"offset": 0, "length": 72})
    raw = []
    for slug, addr in tok:
        acc = accs.get(addr)
        parsed = parse_token_account(acc["data"]) if acc else None
        if parsed and parsed[2] > 0:
            mint, owner, amount = parsed
            raw.append((owner, mint, amount, addr))
            hint.setdefault(owner, slug)
    # ví/PDA không phải token account, không thực thi, có trong adapter: có thể là chủ vault
    for slug, addr in con.execute("""select a.slug, a.address from adapter_addresses a join address_info i using (address)
                                     where i.exists_ and not i.executable
                                     and i.owner not in (select unnest(?))""", [sorted(TOKEN_PROGRAMS)]).fetchall():
        hint.setdefault(addr, slug)
    prices = ensure_prices(con, {m for _, m, _, _ in raw}, sc)
    for owner, mint, amount, addr in raw:
        p, dec = prices.get(mint, (None, None))
        if p is None or dec is None:
            continue
        ui = amount / 10 ** int(dec)
        r = rows.setdefault((owner, mint), [owner, mint, 0.0, p, 0.0, "adapter_rpc", hint.get(owner), [], now])
        r[2] += ui
        r[4] += ui * p
        r[7].append(addr)
    print(f"token account trong adapter: {len(tok)}, có số dư và giá: {len(raw)}")

    # 2. Top holder của token lớn
    if sc is not None:
        extra = [m for m in os.getenv("CUSTODY_EXTRA_MINTS", "").split(",") if is_pubkey(m.strip())]
        by_value = {}
        for (owner, mint), r in rows.items():
            by_value[mint] = by_value.get(mint, 0) + r[4]
        mints = list(dict.fromkeys(list(MAJOR_MINTS) + extra +
                                   sorted(by_value, key=by_value.get, reverse=True)[:TOP_MINTS]))
        items = []
        for mint in mints:
            for page in range(1, HOLDER_PAGES + 1):
                got = sc.token_holders(mint, page, from_value=MIN_USD)
                items += [dict(it, mint=mint) for it in got]
                if len(got) < 40:
                    break
        held = merge_holder_items(items, MIN_USD)
        n_kept = 0
        for (owner, mint), v in held.items():
            if (owner, mint) in rows or (on_curve(owner) and owner not in hint):
                continue  # ví thường ngoài adapter: ví sàn / cá nhân, không phải tài sản dự án
            rows[(owner, mint)] = [owner, mint, None, None, v["value"], "solscan_holders", hint.get(owner),
                                   v["accounts"], now]
            n_kept += 1
        print(f"top holder của {len(mints)} token: {len(items)} dòng, giữ {n_kept} cặp owner/token")

        # 3. Danh mục đầy đủ của từng owner (thay cho số đo lẻ ở 1 và 2)
        owner_value = {}
        for (owner, _), r in rows.items():
            owner_value[owner] = owner_value.get(owner, 0) + (r[4] or 0)
        owners = sorted(set(owner_value) | set(hint), key=lambda o: -owner_value.get(o, 0))[:MAX_OWNERS]
        n_port = 0
        for owner in owners:
            try:
                data = sc.portfolio(owner)
            except SolscanUnavailable as e:
                print(f"[Solscan] bỏ portfolio: {e}")
                break
            prow = portfolio_rows(owner, data, hint.get(owner), now) if data else []
            if not prow:
                continue
            accounts = {m: r[7] for (o, m), r in rows.items() if o == owner}
            for k in [k for k in rows if k[0] == owner]:
                del rows[k]
            for r in prow:
                rows[(owner, r[1])] = list(r[:7]) + [accounts.get(r[1]), now]
            n_port += 1
        print(f"portfolio đọc được: {n_port} / {len(owners)} owner")

    # Ghi custody (thay toàn bộ: mỗi lần chạy là một ảnh chụp)
    out = [(r[0], r[1], r[2], r[3], r[4], r[5], r[6], ",".join(a for a in (r[7] or []) if a) or None, r[8])
           for r in rows.values() if r[4] and r[4] > 0]
    con.execute("delete from custody")
    if out:
        con.executemany("insert into custody values (?, ?, ?, ?, ?, ?, ?, ?, ?)", out)

    # Phân loại owner: ví thường hay PDA, PDA do program nào điều khiển
    owners = sorted({r[0] for r in out})
    info = get_multiple(rpc, owners, data_slice={"offset": 0, "length": 0})
    orows, cands, ctrl = [], [], []
    for o in owners:
        acc = info.get(o)
        oc = on_curve(o)
        orows.append((o, oc, acc is not None, acc["owner"] if acc else None, acc["executable"] if acc else None))
        if oc:
            continue
        if acc and acc["owner"] not in (SYSTEM, *TOKEN_PROGRAMS):
            ctrl.append((o, acc["owner"], "owner", 0, "", None))
        else:
            cands.append((o, "custody"))
    con.executemany("insert or replace into owner_info values (?, ?, ?, ?, ?)", orows)
    if ctrl:
        con.executemany("""insert or replace into pda_controllers (pda, controller, method, n_tx, votes, evidence_sig)
                           values (?, ?, ?, ?, ?, ?)""", ctrl)
    if cands:
        con.executemany("insert or replace into pda_candidates values (?, ?)", cands)
    total = sum(r[4] for r in out)
    print(f"custody: {len(out)} cặp owner/token, {len(owners)} owner, tổng ${total / 1e9:,.2f} tỷ; "
          f"PDA biết ngay program: {len(ctrl)}, cần lần giao dịch (step3j): {len(cands)}")
    con.execute("insert or replace into run_meta values ('custody_time', ?)", [now.isoformat(timespec="seconds")])
    print(f"credit Helius tháng này: {rpc.meter.used}" + (f"; Solscan CU tháng này: {sc.used}" if sc else ""))


if __name__ == "__main__":
    main()
