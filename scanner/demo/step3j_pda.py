"""Bước 3j: tìm program đứng sau các khoá PDA chưa giải mã, và đọc thời gian chờ của DAO.

PDA không có private key: chỉ program sinh ra nó mới ký thay được (invoke_signed). Người thật sự nắm
quyền là program đó, và qua nó là upgrade authority của program đó (step5 lần tiếp, tối đa 3 tầng).

Thứ tự tìm program điều khiển (A1, A2 trong danh sách sửa):
1. 0 credit: account tại địa chỉ PDA do một program (không phải System Program) sở hữu -> program đó.
2. Giao dịch: getSignaturesForAddress(pda, 5) rồi getTransaction từng cái, dừng khi tìm được.
   Lệnh con có PDA trong danh sách account: program gọi là lệnh ở độ sâu stackHeight - 1. Lệnh gọi tới
   loader, token, stake pool được tính nặng hơn. Ghi chữ ký giao dịch làm bằng chứng (evidence_sig).
3. Không có account, không có giao dịch: method = 'chua_hoat_dong' (PDA chưa từng ký).

Thêm:
- A4: program điều khiển là Squads v4 -> thử vault index 0-255 cho các multisig có trong giao dịch.
- A6: bản fork của SPL Governance (bytecode giống >= 0,8) và thời gian biểu quyết + hold-up của DAO.
Credit: tối đa 1 + MAX_PDA_TX mỗi PDA, cộng vài credit đọc bytecode và account governance.
"""
import os
import struct
from collections import Counter

import pandas as pd
from solders.pubkey import Pubkey

from .bytecode_hash import signature, similarity
from .db import connect
from .fetch import get_multiple
from .rpc import Helius
from .step3b_programs import idl_address, parse_idl
from .step3c_keys import SQUADS_V4, vault_pda

MAX_PDA_TX = int(os.getenv("MAX_PDA_TX", "5"))
SYSTEM = "11111111111111111111111111111111"
GOV_MAIN = "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw"
POWER = {"BPFLoaderUpgradeab1e11111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
         "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy",
         "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY", "SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn"}
GOV_TYPES = {3, 4, 9, 10, 18, 19, 20, 21}  # GovernanceV1/V2 và các biến thể Program/Mint/Token
# Program hạ tầng không bao giờ là program "sinh ra" PDA của một dự án: loại khỏi ứng viên điều khiển
INFRA = POWER | {SYSTEM, "ComputeBudget111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
                 "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
                 "AddressLookupTab1e1111111111111111111111111", "Stake11111111111111111111111111111111111111"}
GOKI = "GokivDYuQXPZCWRkwMhdH2h91KpDQXBEmpgBgs55bnpH"
GOKI_DISC = __import__("hashlib").sha256(b"account:SmartWallet").digest()[:8]


def parse_goki(data: bytes):
    """Goki SmartWallet: disc 8, base 32, bump u8, threshold u64, minimum_delay i64, grace_period i64,
    owner_set_seqno u32, num_transactions u64, owners Vec<Pubkey>. -> (threshold, n_owners, delay_s)"""
    if len(data) < 81 or data[:8] != GOKI_DISC:
        return None
    th, delay = struct.unpack_from("<Qq", data, 41)
    n = struct.unpack_from("<I", data, 77)[0]
    return th, n, max(delay, 0)


def goki_owners(data: bytes):
    """Danh sách owner của Goki SmartWallet (Vec<Pubkey> ở offset 77)."""
    import base58
    n = struct.unpack_from("<I", data, 77)[0]
    return [base58.b58encode(data[81 + 32 * i:113 + 32 * i]).decode() for i in range(n)]


def tx_keys(tx):
    meta, msg = tx.get("meta") or {}, tx["transaction"]["message"]
    loaded = meta.get("loadedAddresses") or {}
    return msg["accountKeys"] + loaded.get("writable", []) + loaded.get("readonly", [])


def callers(tx, pda):
    """(Counter program gọi CPI có PDA, Counter program top-level nhận PDA)."""
    meta, msg = tx.get("meta") or {}, tx["transaction"]["message"]
    keys = tx_keys(tx)
    if pda not in keys:
        return Counter(), Counter()
    k = keys.index(pda)
    outer = [keys[ix["programIdIndex"]] for ix in msg["instructions"]]
    top = Counter(outer[i] for i, ix in enumerate(msg["instructions"])
                  if k in ix.get("accounts", []) and outer[i] not in INFRA)
    cpi = Counter()
    for inner in meta.get("innerInstructions") or []:
        stack = {1: outer[inner["index"]]}
        for ii in inner["instructions"]:
            h = ii.get("stackHeight") or 2
            prog = keys[ii["programIdIndex"]]
            stack[h] = prog
            if k in ii.get("accounts", []):
                parent = stack.get(h - 1)
                if parent and parent != prog and parent not in INFRA:
                    cpi[parent] += 3 if prog in POWER else 1
    return cpi, top


def parse_governance(data: bytes):
    """Account Governance (V1/V2) của SPL Governance -> (voting_s, hold_up_s, cool_off_s) hoặc None.
    V2: account_type u8, realm 32, governance_seed 32, reserved u32, rồi GovernanceConfig:
    community_vote_threshold (enum: tag 0/1 kèm 1 byte, tag 2 không kèm), min_community_weight u64,
    min_transaction_hold_up_time u32, voting_base_time u32, community_vote_tipping u8,
    council_vote_threshold, council_veto_vote_threshold, min_council_weight u64, council_vote_tipping u8,
    community_veto_vote_threshold, voting_cool_off_time u32. V1 giống ở ba trường đầu."""
    if len(data) < 90 or data[0] not in GOV_TYPES:
        return None

    def thr(o):
        return o + (2 if data[o] in (0, 1) else 1)
    o = thr(69) + 8
    hold_up, voting = struct.unpack_from("<II", data, o)
    cool = 0
    if data[0] >= 18:
        o = thr(thr(o + 8 + 1)) + 8 + 1
        o = thr(o)
        if o + 4 <= len(data):
            cool = struct.unpack_from("<I", data, o)[0]
    return voting, hold_up, cool


def native_treasury(gov_program: str, governance: str) -> str:
    seeds = [b"native-treasury", bytes(Pubkey.from_string(governance))]
    return str(Pubkey.find_program_address(seeds, Pubkey.from_string(gov_program))[0])


def main():
    con = connect()
    rpc = Helius(con)
    # kết quả cũ trỏ vào program hạ tầng (loader, system...) là sai: tìm lại
    con.execute("delete from pda_controllers where controller in (select unnest(?))", [sorted(INFRA)])
    todo = con.execute("""
        select pubkey, owner_program from keys where key_type = 'pda_unknown'
        and pubkey not in (select pda from pda_controllers where controller is not null)""").fetchall()
    print(f"PDA cần tìm program: {len(todo)}; credit tối đa ~{len(todo) * (1 + MAX_PDA_TX)}")
    squads = {r[0] for r in con.execute("select multisig from squads_multisig").fetchall()}
    rows, sq_rows, keys_seen = [], [], {}
    for n, (pda, owner) in enumerate(todo, 1):
        if owner and owner not in INFRA:  # A1: 0 credit
            rows.append((pda, owner, "owner", 0, "", None))
            continue
        cpi, top, n_tx, ev = Counter(), Counter(), 0, None
        try:
            sigs = rpc.call("getSignaturesForAddress", [pda, {"limit": MAX_PDA_TX}])
        except RuntimeError:
            sigs = []
        for s in sigs:
            try:
                tx = rpc.call("getTransaction", [s["signature"], {"encoding": "json",
                                                                  "maxSupportedTransactionVersion": 1}])
                if not tx:
                    continue
                c, t = callers(tx, pda)
                n_tx += 1
                keys_seen.setdefault(pda, set()).update(tx_keys(tx))
                cpi.update(c)
                top.update(t)
                if c and ev is None:
                    ev = s["signature"]
                if c:  # đã thấy program ký thay: dừng để tiết kiệm credit
                    break
            except (RuntimeError, KeyError, IndexError, TypeError):
                continue
        if cpi:
            ctrl, method = cpi.most_common(1)[0][0], "cpi"
        elif top:
            ctrl, method = top.most_common(1)[0][0], "top_level"
            ev = ev or (sigs[0]["signature"] if sigs else None)
        else:
            ctrl, method = None, "chua_hoat_dong" if not sigs else "khong_tim_thay"
        rows.append((pda, ctrl, method, n_tx, ", ".join(f"{p[:6]}:{v}" for p, v in (cpi + top).most_common(3)), ev))
        # A4: vault Squads v4 có index >= 4
        if ctrl == SQUADS_V4:
            for m in keys_seen.get(pda, set()) & squads:
                hit = next((i for i in range(256) if vault_pda(m, i) == pda), None)
                if hit is not None:
                    sq_rows.append((pda, m, hit))
                    break
        if n % 25 == 0:
            print(f"  {n}/{len(todo)}; credit {rpc.meter.used}")
    df = pd.DataFrame(rows, columns=["pda", "controller", "method", "n_tx", "votes", "evidence_sig"])
    if len(df):
        con.execute("""insert or replace into pda_controllers (pda, controller, method, n_tx, votes, evidence_sig)
                       select * from df""")
    if sq_rows:
        con.executemany("insert or replace into pda_squads values (?, ?, ?)", sq_rows)
    print(f"vault Squads v4 index >= 4 tìm được: {len(sq_rows)} (chạy lại step3c để phân loại)")

    # A6: bản fork của SPL Governance, nhận bằng bytecode
    ctrls = sorted({c for c in con.execute("select controller from pda_controllers").df().controller if c}
                   | {o for o in con.execute("select owner_program from keys").df().owner_program if o})
    pd_of = dict(con.execute("select program_id, programdata from programs where program_id in "
                             "(select unnest(?))", [ctrls + [GOV_MAIN]]).fetchall())
    sigs_ = {}
    items = list(pd_of.items())
    for i in range(0, len(items), 10):
        accs = get_multiple(rpc, [v for _, v in items[i:i + 10]], batch=10)
        for pid, pda_ in items[i:i + 10]:
            acc = accs.get(pda_)
            if acc:
                sigs_[pid] = signature(acc["data"][45:].rstrip(b"\x00"))[1]
    base = sigs_.get(GOV_MAIN)
    # Mỗi DAO thường deploy một bản SPL Governance riêng, khác phiên bản: giống >= 0,5 là đủ nhận ra cùng mã nguồn.
    # Thêm program có tên IDL/nhãn là governance hoặc Realms.
    named = {r_[0] for r_ in con.execute("""select program_id from program_idl where lower(idl_name) like '%governance%'
        union select program_id from program_labels where project = 'realms'""").fetchall()}
    gov = {GOV_MAIN} | (named & set(ctrls)) | {p for p, s_ in sigs_.items() if base is not None and similarity(base, s_) >= 0.5}
    print(f"program SPL Governance (gốc + fork): {len(gov)}")
    con.execute("create table if not exists gov_programs (program_id varchar primary key)")
    con.executemany("insert or replace into gov_programs values (?)", [(g,) for g in gov])

    # DAO: PDA do governance điều khiển -> tìm account Governance -> đọc thời gian biểu quyết và hold-up
    dao = con.execute("""select k.pubkey, coalesce(c.controller, k.owner_program) from keys k
                         left join pda_controllers c on c.pda = k.pubkey
                         where k.key_type in ('spl_governance', 'pda_unknown')""").fetchall()
    owners = {p_: o_ for p_, o_ in con.execute("select pubkey, owner_program from keys").fetchall()}
    gov_acc = {}
    for pda_, g in dao:
        if g not in gov:
            continue
        if owners.get(pda_) in gov:  # chính PDA là account Governance
            gov_acc[pda_] = (g, pda_)
            continue
        for cand in keys_seen.get(pda_, set()):  # native treasury ["native-treasury", governance]
            try:
                if native_treasury(g, cand) == pda_:
                    gov_acc[pda_] = (g, cand)
                    break
            except ValueError:
                continue
    accs = get_multiple(rpc, list({v[1] for v in gov_acc.values()}))
    drows = []
    for pda_, (g, ga) in gov_acc.items():
        acc = accs.get(ga)
        cfg = parse_governance(acc["data"]) if acc else None
        if cfg:
            drows.append((pda_, g, ga, *cfg))
    if drows:
        con.executemany("insert or replace into dao_config values (?, ?, ?, ?, ?, ?)", drows)
    print(f"DAO đọc được thời gian chờ: {len(drows)} / {len(gov_acc)}")

    # Multisig ngoài Squads: Goki Smart Wallet. PDA do Goki điều khiển -> tìm account SmartWallet (chính PDA
    # hoặc account trong giao dịch) -> đọc ngưỡng, số thành viên, thời gian chờ tối thiểu.
    goki_pdas = [r_[0] for r_ in con.execute("select pda from pda_controllers where controller = ?", [GOKI]).fetchall()]
    cand = {p_: [p_] + sorted(keys_seen.get(p_, set())) for p_ in goki_pdas}
    accs = get_multiple(rpc, sorted({c for v in cand.values() for c in v})) if cand else {}
    con.execute("""create table if not exists multisig_other (pda varchar primary key, program varchar, wallet varchar,
                   threshold integer, n_members integer, time_lock_s bigint)""")
    grows = []
    for p_, cs in cand.items():
        for c in cs:
            acc = accs.get(c)
            g_ = parse_goki(acc["data"]) if acc and acc["owner"] == GOKI else None
            if g_:
                grows.append((p_, GOKI, c, *g_, ",".join(goki_owners(acc["data"]))))
                break
    con.execute("alter table multisig_other add column if not exists members varchar")
    if grows:
        con.executemany("""insert or replace into multisig_other (pda, program, wallet, threshold, n_members,
                           time_lock_s, members) values (?, ?, ?, ?, ?, ?, ?)""", grows)
    print(f"multisig Goki đọc được: {len(grows)} / {len(goki_pdas)}")

    # Tên IDL của program điều khiển, để báo cáo ghi "PDA của <tên>"
    known = set(con.execute("select program_id from program_idl").df().program_id)
    need = [c for c in ctrls if c not in known]
    idl = get_multiple(rpc, [idl_address(c) for c in need]) if need else {}
    idl_rows = []
    for c in need:
        acc = idl.get(idl_address(c))
        try:
            parsed = parse_idl(acc["data"]) if acc else None
        except Exception:
            parsed = None
        idl_rows.append((c, parsed[0] if parsed else None, ",".join(parsed[1]) if parsed else None,
                         len(parsed[1]) if parsed else 0))
    if idl_rows:
        con.executemany("insert or replace into program_idl values (?, ?, ?, ?)", idl_rows)

    print(con.execute("select method, count(*) from pda_controllers group by 1 order by 2 desc").df().to_string(index=False))
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
