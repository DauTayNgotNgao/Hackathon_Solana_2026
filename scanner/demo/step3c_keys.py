"""Bước 3c: phân loại khoá nắm quyền: ví thường, multisig Squads v4, PDA chưa giải mã, hay đã khoá.

Quét toàn bộ account Multisig của Squads v4 (getProgramAccountsV2) rồi dựng vault PDA để đối chiếu.
"""
import hashlib
import os
import struct

import base58
import pandas as pd
from solders.pubkey import Pubkey

from .db import connect
from .fetch import get_multiple
from .rpc import Helius

SQUADS_V4 = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"
MULTISIG_DISC = hashlib.sha256(b"account:Multisig").digest()[:8]
VAULT_INDEXES = range(4)
SQUADS_V3 = "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu"
MS_V3_DISC = hashlib.sha256(b"account:Ms").digest()[:8]
# Program quản trị DAO: khoá là PDA do các program này sở hữu thì quyền đi qua biểu quyết
GOVERNANCE_PROGRAMS = {
    "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw": "spl_governance",
}


def parse_ms_v3(data: bytes):
    """Squads v3 Ms: disc(8) threshold u16, authority_index u16, transaction_index u32, ms_change_index u32,
    bump u8, create_key(32), allow_external_execute bool, keys Vec<Pubkey>."""
    threshold, authority_index = struct.unpack_from("<HH", data, 8)
    o = 8 + 2 + 2 + 4 + 4 + 1 + 32 + 1
    n = struct.unpack_from("<I", data, o)[0]
    return threshold, authority_index, n


def ms_v3_members(data: bytes):
    o = 8 + 2 + 2 + 4 + 4 + 1 + 32 + 1
    n = struct.unpack_from("<I", data, o)[0]
    o += 4
    return [base58.b58encode(data[o + 32 * i:o + 32 * i + 32]).decode() for i in range(n)]


# Squads v4 Member { key: Pubkey, permissions: Permissions { mask: u8 } }: Initiate = 1, Vote = 2, Execute = 4.
# Ngưỡng chỉ đếm thành viên có quyền Vote; giao dịch chỉ chạy khi có một thành viên có quyền Execute.
INITIATE, VOTE, EXECUTE = 1, 2, 4


def ms_v4_members(data: bytes):
    """-> [(member, mask)] của Squads v4 Multisig (cùng offset với parse_multisig)."""
    o = 8 + 32 + 32 + 2 + 4 + 8 + 8
    o += 1 + (32 if data[o] == 1 else 0)
    o += 1
    n = struct.unpack_from("<I", data, o)[0]
    o += 4
    return [(base58.b58encode(data[o + 33 * i:o + 33 * i + 32]).decode(), data[o + 33 * i + 32]) for i in range(n)]


# Authority Guard (programs/authority-guard, docs/data-contract.md mục 3): account Guard 273 byte
GUARD_PROGRAMS = [p for p in os.getenv("GUARD_PROGRAM_IDS", "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf").split(",") if p]
GUARD_DISC = hashlib.sha256(b"account:Guard").digest()[:8]
VECTOR_PROGRAM = "vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny"  # tài khoản Vector = khoá Falcon-512


def parse_guard(data: bytes):
    """-> dict operator, guardians, threshold, delays, mode; None nếu không phải Guard."""
    if len(data) < 273 or data[:8] != GUARD_DISC:
        return None
    b58 = lambda o: base58.b58encode(data[o:o + 32]).decode()  # noqa: E731
    count = data[240]
    return {
        "operator": b58(48),
        "guardians": [b58(80 + 32 * i) for i in range(min(count, 5))],
        "guardian_threshold": data[241],
        "operator_delay": struct.unpack_from("<q", data, 242)[0],
        "guardian_delay": struct.unpack_from("<q", data, 250)[0],
        "mode": data[258],
    }


def guard_authority(guard: str, program: str) -> str:
    return str(Pubkey.find_program_address([b"authority", bytes(Pubkey.from_string(guard))],
                                           Pubkey.from_string(program))[0])


def authority_pda_v3(ms: str, index: int) -> str:
    seeds = [b"squad", bytes(Pubkey.from_string(ms)), struct.pack("<I", index), b"authority"]
    return str(Pubkey.find_program_address(seeds, Pubkey.from_string(SQUADS_V3))[0])


DEFAULT_PUBKEY = "11111111111111111111111111111111"


def parse_multisig(data: bytes):
    """Squads v4 Multisig. Trả về (threshold, time_lock, members, config_authority).
    config_authority khác mặc định = multisig "có người điều khiển": khoá đó đổi được thành viên,
    ngưỡng, time lock mà không cần biểu quyết."""
    config_authority = base58.b58encode(data[40:72]).decode()
    o = 8 + 32 + 32  # discriminator, create_key, config_authority
    threshold, time_lock = struct.unpack_from("<HI", data, o)
    o += 2 + 4 + 8 + 8  # threshold, time_lock, transaction_index, stale_transaction_index
    o += 1 + (32 if data[o] == 1 else 0)  # rent_collector: Option<Pubkey>
    o += 1  # bump
    n = struct.unpack_from("<I", data, o)[0]
    o += 4
    members = [base58.b58encode(data[o + 33 * i:o + 33 * i + 32]).decode() for i in range(n)]
    return threshold, time_lock, members, (None if config_authority == DEFAULT_PUBKEY else config_authority)


def scan_squads(rpc, program=SQUADS_V4, disc=MULTISIG_DISC):
    key, out = None, []
    flt = [{"memcmp": {"offset": 0, "bytes": base58.b58encode(disc).decode()}}]
    while True:
        cfg = {"encoding": "base64", "filters": flt, "limit": 1000}
        if key:
            cfg["paginationKey"] = key
        res = rpc.call("getProgramAccountsV2", [program, cfg])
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
    # upgrade authority của program điều khiển PDA (step3j), để biết ai đứng sau PDA
    try:
        keys += [r[0] for r in con.execute("""
            select distinct d.upgrade_authority from pda_controllers c join programs p on p.program_id = c.controller
            join programdata d using (programdata) where d.upgrade_authority is not null""").fetchall()]
        keys = list(dict.fromkeys(keys))
    except Exception:
        pass
    # chủ vault đo ở step3l, và thành viên multisig đã biết (multisig lồng nhau)
    for sql in ("select distinct owner from custody", "select distinct member from ms_members",
                "select pda from pda_candidates"):
        try:
            keys += [r[0] for r in con.execute(sql).fetchall()]
        except Exception:
            pass
    keys = [k for k in dict.fromkeys(keys) if k]
    print(f"khoá cần phân loại: {len(keys)}")

    rows, vault_to_ms, mem_rows = [], {}, []
    for acc in scan_squads(rpc):
        try:
            th, tl, members, ca = parse_multisig(base64.b64decode(acc["account"]["data"][0]))
        except Exception:
            continue
        rows.append((acc["pubkey"], th, len(members), tl, ",".join(members), ca))
        try:
            mem_rows.extend((acc["pubkey"], m, bool(mask & INITIATE), bool(mask & VOTE), bool(mask & EXECUTE))
                            for m, mask in ms_v4_members(base64.b64decode(acc["account"]["data"][0])))
        except Exception:
            pass
    ms = pd.DataFrame(rows, columns=["multisig", "threshold", "n_members", "time_lock_s", "members", "config_authority"])
    con.execute("""insert or replace into squads_multisig (multisig, threshold, n_members, time_lock_s, members,
                   config_authority) select * from ms""")
    print(f"multisig Squads v4 đọc được: {len(ms)}; có config_authority: {ms.config_authority.notna().sum()}")

    key_set = set(keys)
    info = {r[0]: r[1:] for r in rows}
    for m in info:
        for i in VAULT_INDEXES:
            v = vault_pda(m, i)
            if v in key_set:
                vault_to_ms[v] = m
    # vault index >= 4: step3j tìm ra multisig qua giao dịch rồi thử index 0-255
    for pda_, m in con.execute("select pda, multisig from pda_squads").fetchall():
        if pda_ in key_set and m in info:
            vault_to_ms[pda_] = m

    # Squads v3: khoá quyền là PDA ["squad", ms, authority_index u32, "authority"]
    v3_map = {}
    for acc in scan_squads(rpc, SQUADS_V3, MS_V3_DISC):
        try:
            th, ai, n = parse_ms_v3(base64.b64decode(acc["account"]["data"][0]))
        except Exception:
            continue
        for i in range(1, min(ai, 256) + 1):  # mọi authority đã tạo (chặn 256 phòng dữ liệu hỏng)
            pda = authority_pda_v3(acc["pubkey"], i)
            if pda in key_set:
                v3_map[pda] = (acc["pubkey"], th, n)
                try:  # v3 không có phân quyền: mọi thành viên đều duyệt và thực thi được
                    mem_rows.extend((acc["pubkey"], m, True, True, True)
                                    for m in ms_v3_members(base64.b64decode(acc["account"]["data"][0])))
                except Exception:
                    pass
    print(f"khoá thuộc Squads v3: {len(v3_map)}")
    # chỉ giữ thành viên của multisig thực sự nắm quyền (bảng nhỏ)
    used_ms = set(vault_to_ms.values()) | {v[0] for v in v3_map.values()}
    mem_rows = [r for r in mem_rows if r[0] in used_ms]
    if mem_rows:
        con.executemany("insert or replace into ms_members values (?, ?, ?, ?, ?)", mem_rows)
    print(f"thành viên multisig (kèm quyền vote/execute): {len(mem_rows)}")

    # Authority Guard: authority là PDA ["authority", guard] của program Guard
    guard_map = {}
    for gp in GUARD_PROGRAMS:
        try:
            accs_g = scan_squads(rpc, gp, GUARD_DISC)
        except RuntimeError:
            accs_g = []
        for acc in accs_g:
            g = parse_guard(base64.b64decode(acc["account"]["data"][0]))
            if g:
                guard_map[guard_authority(acc["pubkey"], gp)] = (acc["pubkey"], gp, g)
    if guard_map:
        gaccs = get_multiple(rpc, sorted({x for _, _, g in guard_map.values() for x in g["guardians"]}),
                             data_slice={"offset": 0, "length": 0})
        grows = []
        for auth, (guard, gp, g) in guard_map.items():
            kinds = []
            for x in g["guardians"]:
                acc = gaccs.get(x)
                kinds.append("falcon" if acc and acc["owner"] == VECTOR_PROGRAM
                             else "ed25519" if Pubkey.from_string(x).is_on_curve() else "other")
            grows.append((auth, guard, gp, g["operator"], ",".join(g["guardians"]), ",".join(kinds),
                          g["guardian_threshold"], g["operator_delay"], g["guardian_delay"], g["mode"]))
        con.executemany("insert or replace into guards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", grows)
    print(f"authority thuộc Authority Guard: {len(guard_map)}")

    # PDA còn lại: xem account đó do program nào sở hữu (DAO governance...)
    rest = [k for k in keys if k not in vault_to_ms and k not in v3_map and not Pubkey.from_string(k).is_on_curve()]
    try:  # bản fork của SPL Governance do step3j nhận ra bằng bytecode
        for (g,) in con.execute("select program_id from gov_programs").fetchall():
            GOVERNANCE_PROGRAMS.setdefault(g, "spl_governance")
    except Exception:
        pass
    owners = {k: (acc["owner"] if acc else None)
              for k, acc in get_multiple(rpc, rest, data_slice={"offset": 0, "length": 0}).items()}

    out = []
    for k in keys:
        if k in guard_map:  # data-contract mục 4
            out.append((k, "pda_program", guard_map[k][1], guard_map[k][0], None, None, None))
            continue
        if k in v3_map:
            ms_, th, n = v3_map[k]
            out.append((k, "squads_v3", SQUADS_V3, ms_, th, n, 0))
            continue
        if k in owners and owners[k] in GOVERNANCE_PROGRAMS:
            out.append((k, GOVERNANCE_PROGRAMS[owners[k]], owners[k], None, None, None, None))
            continue
        if k in vault_to_ms:
            th, n, tl, _, _ = info[vault_to_ms[k]]
            out.append((k, "squads_v4", SQUADS_V4, vault_to_ms[k], th, n, tl))
        elif Pubkey.from_string(k).is_on_curve():
            out.append((k, "wallet", None, None, 1, 1, 0))
        elif owners.get(k) == VECTOR_PROGRAM:  # thành viên / guardian là khoá Falcon-512 qua Vector
            out.append((k, "falcon", VECTOR_PROGRAM, None, None, None, None))
        else:
            out.append((k, "pda_unknown", owners.get(k), None, None, None, None))
    df = pd.DataFrame(out, columns=["pubkey", "key_type", "owner_program", "multisig",
                                    "threshold", "n_members", "time_lock_s"])
    con.execute("insert or replace into keys select * from df")
    print(df.key_type.value_counts().to_string())
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
