"""Bước 3m: đo tiền theo từng program cho các case study (Raydium, Orca), bằng RPC, kèm slot và bằng chứng.

Trả lời: nếu thay được code của program này thì rút được bao nhiêu từ các vault do PDA của CHÍNH program ký.

Cách tìm vault theo `cases.py` (authority / pool / adapter). Với mỗi vault ghi: program điều khiển, chủ (owner),
mint, số dư thô, decimals đọc từ account mint, giá, giá trị, cách tìm, bằng chứng chủ sở hữu, slot đọc.

Lọc thanh khoản: chỉ cộng token có giá DefiLlama với confidence >= 0,9 (DefiLlama tự chấm theo thanh khoản).
Token còn lại không cộng, chỉ đếm số vault bị loại. Vì vậy với pool token lạ / SOL, chỉ phía SOL được cộng:
v_direct là cận dưới.

Chưa gồm: SOL gốc (lamports) trong account của program, tài sản đang stake, tiền gửi sang program khác.
Credit: ~1 credit / trang getProgramAccountsV2 (tối đa 10.000 account), ~1 credit / 100 vault đọc số dư.
"""
import base64
import os
import struct
from collections import Counter
from datetime import datetime

import base58
from solders.pubkey import Pubkey

from .cases import CASES
from .db import connect
from .fetch import get_multiple
from .prices import MAJOR_MINTS, llama_prices
from .rpc import Helius

TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
ROW_MIN_USD = float(os.getenv("VAULT_ROW_MIN_USD", "100"))      # vault nhỏ hơn gộp thành một dòng "dust"
MINT_MIN_USD = float(os.getenv("VAULT_MINT_MIN_USD", "10000"))  # token phát hiện qua Solscan phải đạt mức này
MIN_POOLS_FOR_PRICE = int(os.getenv("VAULT_MIN_POOLS", "3"))    # chỉ hỏi giá token có mặt ở >= 3 pool (ngoài MAJOR)
PAGE = 10_000



def b58(b):
    return base58.b58encode(bytes(b)).decode()


def pda(seeds, program):
    return str(Pubkey.find_program_address(list(seeds), Pubkey.from_string(program))[0])


def parse_pairs(data: bytes, lo: int, pairs):
    """Từ dataSlice bắt đầu ở offset lo -> [(mint, vault)]."""
    out = []
    for moff, voff in pairs:
        m, v = data[moff - lo:moff - lo + 32], data[voff - lo:voff - lo + 32]
        if len(m) == 32 and len(v) == 32 and any(m) and any(v):
            out.append((b58(m), b58(v)))
    return out


def owner_evidence(owner, pool, program, derive=None):
    """Chủ vault có đúng do program ký không. Trả về mã bằng chứng hoặc None."""
    if owner == pool:
        return "owner_is_pool_account"
    derive = derive or (lambda: pda([bytes(Pubkey.from_string(pool))], program))
    if owner == derive():
        return "owner_is_pda_of_pool"
    return None


def gpa(rpc, program, filters, data_slice):
    """getProgramAccountsV2 có phân trang. -> [(pubkey, bytes)]."""
    out, key = [], None
    while True:
        cfg = {"encoding": "base64", "filters": filters, "limit": PAGE, "dataSlice": data_slice}
        if key:
            cfg["paginationKey"] = key
        try:
            res = rpc.call("getProgramAccountsV2", [program, cfg])
        except RuntimeError as e:  # gói không cho trang 10.000: lùi về 1.000
            if cfg["limit"] > 1000 and "limit" in str(e).lower():
                cfg["limit"] = 1000
                res = rpc.call("getProgramAccountsV2", [program, cfg])
            else:
                raise
        accs = res.get("accounts", []) if isinstance(res, dict) else res
        out += [(a["pubkey"], base64.b64decode(a["account"]["data"][0])) for a in accs]
        key = res.get("paginationKey") if isinstance(res, dict) else None
        if not key or not accs:
            return out


def mint_info(rpc, mints):
    """mint -> (decimals, token program)."""
    out = {}
    for m, acc in get_multiple(rpc, mints, data_slice={"offset": 44, "length": 1}).items():
        if acc and acc["data"]:
            out[m] = (acc["data"][0], acc["owner"])
    return out


class Measure:
    def __init__(self, rpc, case_key, program, now):
        self.rpc, self.case_key, self.program, self.now = rpc, case_key, program, now
        self.rows, self.excluded, self.mismatch = [], 0, 0
        self.liquid = set()

    def add(self, vault, owner, mint, amount, dec, price, method, evidence, slot):
        value = amount / 10 ** dec * price
        self.rows.append((vault, self.program, self.case_key, owner, mint, amount, dec, price, value, method,
                          evidence, slot, self.now))

    def compact(self):
        """Gộp vault dưới ROW_MIN_USD thành một dòng mỗi mint, để bảng không quá lớn."""
        keep, dust = [], {}
        for r in self.rows:
            if r[8] >= ROW_MIN_USD:
                keep.append(r)
            else:
                d = dust.setdefault(r[4], [f"dust:{self.program[:8]}:{r[4]}", self.program, self.case_key, None,
                                           r[4], 0, r[6], r[7], 0.0, r[9], "gộp các vault nhỏ", r[11], self.now])
                d[5] += r[5]
                d[8] += r[8]
        return keep + [tuple(d) for d in dust.values()]


def run_authority(rpc, m: Measure, cfg, sc):
    auth = pda(cfg["seeds"], m.program)
    cands = set(MAJOR_MINTS) | {x for x in os.getenv("CASE_EXTRA_MINTS", "").split(",") if x}
    if sc is not None:
        try:
            for t in (sc.portfolio(auth).get("tokens") or []):
                if (t.get("value") or 0) >= MINT_MIN_USD:
                    cands.add(t["token_address"])
        except Exception as e:  # noqa: BLE001 - Solscan chỉ giúp tìm token, không bắt buộc
            print(f"  [Solscan] bỏ qua: {e}")
    prices = llama_prices(sorted(cands))
    info = mint_info(rpc, sorted(prices))
    slot = rpc.call("getSlot", [])
    n = 0
    for mint, (price, sym, _) in prices.items():
        if mint not in info:
            continue
        dec, tprog = info[mint]
        flt = [{"memcmp": {"offset": 0, "bytes": mint}}, {"memcmp": {"offset": 32, "bytes": auth}}]
        if tprog == TOKEN:
            flt.append({"dataSize": 165})
        for pubkey, data in gpa(rpc, tprog, flt, {"offset": 64, "length": 8}):
            amount = struct.unpack("<Q", data)[0]
            if amount:
                m.add(pubkey, auth, mint, amount, dec, price, "authority_pda", f"owner = PDA{cfg['seeds']} của program",
                      slot)
                n += 1
        m.liquid.add(mint)
    return {"n_pools": None, "n_vaults": n, "slot_start": slot, "note": f"authority {auth}"}


def run_pool(rpc, m: Measure, cfg):
    lo = min(min(p) for p in cfg["pairs"])
    hi = max(max(p) for p in cfg["pairs"]) + 32
    pools = gpa(rpc, m.program, [{"dataSize": cfg["size"]}], {"offset": lo, "length": hi - lo})
    pairs = [(pool, mint, vault) for pool, data in pools for mint, vault in parse_pairs(data, lo, cfg["pairs"])]
    seen = Counter(mint for _, mint, _ in pairs)
    ask = sorted({x for x, c in seen.items() if c >= MIN_POOLS_FOR_PRICE} | (set(MAJOR_MINTS) & set(seen)))
    prices = llama_prices(ask)
    info = mint_info(rpc, sorted(prices))
    want = [(pool, mint, vault) for pool, mint, vault in pairs if mint in prices and mint in info]
    m.excluded = len(pairs) - len(want)
    slot = rpc.call("getSlot", [])
    accs = get_multiple(rpc, [v for _, _, v in want], data_slice={"offset": 0, "length": 72})
    n = 0
    for pool, mint, vault in want:
        acc = accs.get(vault)
        if not acc or len(acc["data"]) < 72:
            continue
        vmint, owner = b58(acc["data"][0:32]), b58(acc["data"][32:64])
        amount = struct.unpack_from("<Q", acc["data"], 64)[0]
        ev = owner_evidence(owner, pool, m.program) if vmint == mint else None
        if ev is None:
            m.mismatch += 1
            continue
        if amount:
            dec, _ = info[mint]
            m.add(vault, owner, mint, amount, dec, prices[mint][0], "pool_account", f"{ev}; pool {pool}", slot)
            n += 1
        m.liquid.add(mint)
    return {"n_pools": len(pools), "n_vaults": n, "slot_start": slot, "note": None}


def run_adapter(rpc, con, m: Measure, slugs):
    toks = [a for (a,) in con.execute("select address from adapter_addresses where slug in (select unnest(?))",
                                      [slugs]).fetchall()]
    slot = rpc.call("getSlot", [])
    accs = get_multiple(rpc, toks, data_slice={"offset": 0, "length": 72})
    found = []
    for addr, acc in accs.items():
        if acc and acc["owner"] in (TOKEN, TOKEN_2022) and len(acc["data"]) >= 72:
            found.append((addr, b58(acc["data"][0:32]), b58(acc["data"][32:64]),
                          struct.unpack_from("<Q", acc["data"], 64)[0]))
    ctrl = dict(con.execute("select pda, controller from pda_controllers").fetchall())
    owners = get_multiple(rpc, sorted({o for _, _, o, _ in found}), data_slice={"offset": 0, "length": 0})
    prices = llama_prices(sorted({mt for _, mt, _, _ in found}))
    info = mint_info(rpc, sorted(prices))
    n = unassigned = 0
    for addr, mint, owner, amount in found:
        oacc = owners.get(owner)
        if ctrl.get(owner) == m.program:
            ev = "owner do program điều khiển (step3j)"
        elif oacc and oacc["owner"] == m.program:
            ev = "owner là account của program"
        else:
            unassigned += 1
            if not Pubkey.from_string(owner).is_on_curve():  # để step3c/step3j tìm program điều khiển, chạy lại 3m
                con.execute("insert or replace into pda_candidates values (?, 'case_adapter')", [owner])
            continue
        if mint not in prices or mint not in info:
            m.excluded += 1
            continue
        if amount:
            m.add(addr, owner, mint, amount, info[mint][0], prices[mint][0], "adapter", ev, slot)
            n += 1
        m.liquid.add(mint)
    return {"n_pools": None, "n_vaults": n, "slot_start": slot,
            "note": f"{len(found)} token account trong adapter, {unassigned} chưa gán được cho program này"}


def main():
    con = connect()
    rpc = Helius(con)
    try:
        from .solscan import Solscan
        sc = Solscan(con)
    except Exception:  # noqa: BLE001
        sc = None
    only = [x for x in os.getenv("CASES", "").split(",") if x]
    now = datetime.now()
    for key, case in CASES.items():
        if only and key not in only:
            continue
        print(f"== {case['name']} ==")
        for program, cfg in case["programs"].items():
            m = Measure(rpc, key, program, now)
            used = rpc.meter.used
            if cfg["strategy"] == "authority":
                info = run_authority(rpc, m, cfg, sc)
            elif cfg["strategy"] == "pool":
                info = run_pool(rpc, m, cfg)
            else:
                info = run_adapter(rpc, con, m, case["slugs"])
            slot_end = rpc.call("getSlot", [])
            rows = m.compact()
            con.execute("delete from vaults where program_id = ?", [program])
            if rows:
                con.executemany("insert or replace into vaults values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
            total = sum(r[8] for r in m.rows)
            con.execute("insert or replace into vault_runs values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [program, key, cfg["strategy"], info["n_pools"], info["n_vaults"], len(m.liquid), total,
                         m.excluded, m.mismatch, info["slot_start"], slot_end, now, info["note"]])
            print(f"  {cfg['name']} ({program[:8]}…, {cfg['strategy']}): {info['n_vaults']} vault, "
                  f"${total / 1e6:,.2f} tr; loại {m.excluded} vault token kém thanh khoản, "
                  f"{m.mismatch} vault sai chủ; slot {info['slot_start']}–{slot_end}; "
                  f"{rpc.meter.used - used} credit")
    con.execute("insert or replace into run_meta values ('vault_time', ?)", [now.isoformat(timespec="seconds")])
    print(f"credit Helius tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
