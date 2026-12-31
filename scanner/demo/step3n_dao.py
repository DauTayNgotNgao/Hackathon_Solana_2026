"""Bước 3n: DAO thật sự cần bao nhiêu khoá Ed25519 để thông qua một đề xuất.

Với mỗi khoá là PDA của SPL Governance (dao_config từ step3j):
1. Đọc account Governance: realm, ngưỡng "Yes" của cộng đồng và của council (YesVotePercentage).
2. Đọc Realm: mint cộng đồng, mint council, nguồn tính tổng phiếu tối đa.
3. Lấy mọi TokenOwnerRecord của realm (getProgramAccountsV2, 1 credit/trang): ai đã nạp bao nhiêu token.
4. Số chủ ví nạp nhiều nhất cần gộp lại để vượt ngưỡng = số khoá phải phá. Ghi đúng các ví đó.
Nếu tổng token đã nạp không đủ ngưỡng (DAO dùng plugin như VSR, phiếu không nằm trong TokenOwnerRecord)
thì ghi chú `voter_weight_plugin` và để trống: step5 coi đường đó là chưa biết, không coi là an toàn.
"""
import base64
import struct

import base58

from .db import connect
from .fetch import get_multiple
from .rpc import Helius

TOR_TYPES = (2, 17)        # TokenOwnerRecord V1, V2
REALM_TYPES = (1, 16)      # Realm V1, V2
DISABLED = None


def _thr(data, o):
    """VoteThreshold: tag 0 YesVotePercentage(u8), 1 QuorumPercentage(u8), 2 Disabled. -> (pct, offset kế)."""
    tag = data[o]
    if tag in (0, 1):
        return data[o + 1], o + 2
    return DISABLED, o + 1


def parse_governance_thresholds(data: bytes):
    """-> (realm, community_pct, council_pct) của account Governance V1/V2."""
    realm = base58.b58encode(data[1:33]).decode()
    community, o = _thr(data, 69)
    o += 8 + 4 + 4 + 1  # min_community_weight, hold_up, voting_base_time, community_vote_tipping
    council, _ = _thr(data, o)
    return realm, community, council


def parse_realm(data: bytes):
    """-> (community_mint, council_mint | None, max_source_tag, max_source_value)."""
    if len(data) < 59 or data[0] not in REALM_TYPES:
        return None
    community = base58.b58encode(data[1:33]).decode()
    tag, value = data[49], struct.unpack_from("<Q", data, 50)[0]
    council = base58.b58encode(data[59:91]).decode() if len(data) >= 91 and data[58] == 1 else None
    return community, council, tag, value


def parse_tor(data: bytes):
    """TokenOwnerRecord -> (mint, owner, deposit)."""
    if len(data) < 105 or data[0] not in TOR_TYPES:
        return None
    return (base58.b58encode(data[33:65]).decode(), base58.b58encode(data[65:97]).decode(),
            struct.unpack_from("<Q", data, 97)[0])


def min_voters(deposits, pct, max_weight):
    """Ít ví nhất (nạp nhiều nhất trước) để tổng phiếu >= pct% tổng tối đa. None nếu không đạt được."""
    if pct is None or not max_weight:
        return None
    need = max_weight * pct / 100
    total, chosen = 0, []
    for owner, w in sorted(deposits.items(), key=lambda kv: -kv[1]):
        if w <= 0:
            break
        total += w
        chosen.append(owner)
        if total >= need:
            return chosen
    return None


def max_weight(supply, tag, value):
    """community_mint_max_voter_weight_source: 0 SupplyFraction (cơ số 10^10), 1 Absolute."""
    if supply is None:
        return None
    if tag == 0:
        return supply * value / 10_000_000_000
    if tag == 1:
        return value
    return supply


def records(rpc, program, realm):
    out = []
    for t in TOR_TYPES:
        key = None
        flt = [{"memcmp": {"offset": 0, "bytes": base58.b58encode(bytes([t])).decode()}},
               {"memcmp": {"offset": 1, "bytes": realm}}]
        while True:
            cfg = {"encoding": "base64", "filters": flt, "limit": 1000,
                   "dataSlice": {"offset": 0, "length": 105}}
            if key:
                cfg["paginationKey"] = key
            res = rpc.call("getProgramAccountsV2", [program, cfg])
            accs = res.get("accounts", []) if isinstance(res, dict) else res
            out += [parse_tor(base64.b64decode(a["account"]["data"][0])) for a in accs]
            key = res.get("paginationKey") if isinstance(res, dict) else None
            if not key or not accs:
                break
    return [r for r in out if r]


def mint_supply(accs, mint):
    acc = accs.get(mint)
    return struct.unpack_from("<Q", acc["data"], 36)[0] if acc and len(acc["data"]) >= 44 else None


def main():
    con = connect()
    rpc = Helius(con)
    daos = con.execute("select pda, governance_program, governance from dao_config").fetchall()
    gaccs = get_multiple(rpc, sorted({g for _, _, g in daos}))
    gov = {}
    for pda, prog, g in daos:
        acc = gaccs.get(g)
        if acc:
            try:
                gov[pda] = (prog, g, *parse_governance_thresholds(acc["data"]))
            except (IndexError, struct.error):
                continue
    raccs = get_multiple(rpc, sorted({v[2] for v in gov.values()}))
    realms = {r: parse_realm(a["data"]) for r, a in raccs.items() if a}
    maccs = get_multiple(rpc, sorted({m for v in realms.values() if v for m in v[:2] if m}),
                         data_slice={"offset": 0, "length": 44})
    cache, rows = {}, []
    for pda, (prog, g, realm, c_pct, k_pct) in gov.items():
        info = realms.get(realm)
        if not info:
            rows.append((pda, g, realm, c_pct, k_pct, None, None, "realm_unreadable"))
            continue
        cmint, kmint, tag, value = info
        if (prog, realm) not in cache:
            cache[(prog, realm)] = records(rpc, prog, realm)
        dep = {"c": {}, "k": {}}
        for mint, owner, amount in cache[(prog, realm)]:
            side = "c" if mint == cmint else "k" if mint == kmint else None
            if side:
                dep[side][owner] = dep[side].get(owner, 0) + amount
        c_set = min_voters(dep["c"], c_pct, max_weight(mint_supply(maccs, cmint), tag, value))
        k_set = min_voters(dep["k"], k_pct, mint_supply(maccs, kmint)) if kmint else None
        notes = []
        if c_pct is not None and c_set is None:
            notes.append("voter_weight_plugin")
        if kmint and k_pct is not None and k_set is None:
            notes.append("council_unreachable")
        rows.append((pda, g, realm, c_pct, k_pct, ",".join(c_set) if c_set else None,
                     ",".join(k_set) if k_set else None, ";".join(notes) or None))
    if rows:
        con.executemany("insert or replace into dao_power values (?, ?, ?, ?, ?, ?, ?, ?)", rows)
    ok = sum(1 for r in rows if r[5] or r[6])
    print(f"DAO đọc được số ví cần để thông qua: {ok} / {len(daos)}")
    for r in rows[:20]:
        c = len(r[5].split(",")) if r[5] else "-"
        k = len(r[6].split(",")) if r[6] else "-"
        print(f"  {r[0][:8]}… cộng đồng {r[3]}% -> {c} ví; council {r[4]}% -> {k} ví {r[7] or ''}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
