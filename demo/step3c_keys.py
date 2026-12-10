"""Bước 3c: phân loại khoá nắm quyền: ví thường, multisig Squads v4, PDA chưa giải mã, hay đã khoá.

Quét toàn bộ account Multisig của Squads v4 (getProgramAccountsV2) rồi dựng vault PDA để đối chiếu.
"""
import hashlib
import struct

import base58
import pandas as pd
from solders.pubkey import Pubkey

from .db import connect
from .rpc import Helius

SQUADS_V4 = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"
MULTISIG_DISC = hashlib.sha256(b"account:Multisig").digest()[:8]
VAULT_INDEXES = range(4)


def parse_multisig(data: bytes):
    o = 8 + 32 + 32  # discriminator, create_key, config_authority
    threshold, time_lock = struct.unpack_from("<HI", data, o)
    o += 2 + 4 + 8 + 8  # threshold, time_lock, transaction_index, stale_transaction_index
    o += 1 + (32 if data[o] == 1 else 0)  # rent_collector: Option<Pubkey>
    o += 1  # bump
    n = struct.unpack_from("<I", data, o)[0]
    o += 4
    members = [base58.b58encode(data[o + 33 * i:o + 33 * i + 32]).decode() for i in range(n)]
    return threshold, time_lock, members


def scan_squads(rpc):
    key, out = None, []
    flt = [{"memcmp": {"offset": 0, "bytes": base58.b58encode(MULTISIG_DISC).decode()}}]
    while True:
        cfg = {"encoding": "base64", "filters": flt, "limit": 1000}
        if key:
            cfg["paginationKey"] = key
        res = rpc.call("getProgramAccountsV2", [SQUADS_V4, cfg])
        accounts = res.get("accounts", []) if isinstance(res, dict) else res
        out.extend(accounts)
        key = res.get("paginationKey") if isinstance(res, dict) else None
        if not key or not accounts:
            return out


def vault_pda(multisig: str, index: int) -> str:
    seeds = [b"multisig", bytes(Pubkey.from_string(multisig)), b"vault", bytes([index])]
    return str(Pubkey.find_program_address(seeds, Pubkey.from_string(SQUADS_V4))[0])


def main():
    import base64
    con = connect()
    rpc = Helius(con)
    keys = [r[0] for r in con.execute("""
        select distinct d.upgrade_authority from deep_programs x
        join programs p using (program_id) join programdata d using (programdata)
        where d.upgrade_authority is not null
        union select mint_authority from mints where mint_authority is not null
        union select freeze_authority from mints where freeze_authority is not null
        union select permanent_delegate from mints where permanent_delegate is not null
        union select manager from stake_pools union select staker from stake_pools
        union select d.upgrade_authority from programs p join programdata d using (programdata)
        where p.program_id in (select distinct program from stake_pools) and d.upgrade_authority is not null"""
    ).fetchall()]
    print(f"khoá cần phân loại: {len(keys)}")

    rows, vault_to_ms = [], {}
    for acc in scan_squads(rpc):
        try:
            th, tl, members = parse_multisig(base64.b64decode(acc["account"]["data"][0]))
        except Exception:
            continue
        rows.append((acc["pubkey"], th, len(members), tl, ",".join(members)))
    ms = pd.DataFrame(rows, columns=["multisig", "threshold", "n_members", "time_lock_s", "members"])
    con.execute("insert or replace into squads_multisig select * from ms")
    print(f"multisig Squads v4 đọc được: {len(ms)}")

    key_set = set(keys)
    info = {r[0]: r[1:] for r in rows}
    for m in info:
        for i in VAULT_INDEXES:
            v = vault_pda(m, i)
            if v in key_set:
                vault_to_ms[v] = m

    out = []
    for k in keys:
        if k in vault_to_ms:
            th, n, tl, _ = info[vault_to_ms[k]]
            out.append((k, "squads_v4", SQUADS_V4, vault_to_ms[k], th, n, tl))
        elif Pubkey.from_string(k).is_on_curve():
            out.append((k, "wallet", None, None, 1, 1, 0))
        else:
            out.append((k, "pda_unknown", None, None, None, None, None))
    df = pd.DataFrame(out, columns=["pubkey", "key_type", "owner_program", "multisig",
                                    "threshold", "n_members", "time_lock_s"])
    con.execute("insert or replace into keys select * from df")
    print(df.key_type.value_counts().to_string())
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
