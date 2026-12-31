"""Bước 3h: đồ thị CPI. Lấy mẫu N_BLOCKS block gần đây, ghi lại program nào gọi program nào (inner instruction).

Mỗi block 1 lần getBlock. Block nặng vài MB nên chỉ đọc rồi bỏ, chỉ lưu số đếm cạnh.
"""
import os
from collections import Counter

import pandas as pd

from .db import connect
from .rpc import Helius

N_BLOCKS = int(os.getenv("N_BLOCKS", "200"))
STEP = int(os.getenv("BLOCK_STEP", "2000"))  # ~13 phút giữa hai block lấy mẫu


def main():
    con = connect()
    rpc = Helius(con, rps=4)
    top = rpc.call("getSlot", [{"commitment": "finalized"}])
    edges, txc = Counter(), Counter()
    ok, errs, bad_tx = 0, 0, 0
    print(f"slot finalized mới nhất: {top}")
    for b in range(N_BLOCKS):
        slot = top - 150 - b * STEP
        try:
            blk = rpc.call("getBlock", [slot, {"encoding": "json", "transactionDetails": "full", "rewards": False,
                                               "maxSupportedTransactionVersion": 1}])
        except Exception as e:  # slot bị bỏ qua (skipped) hoặc lỗi khác: in 3 lỗi đầu để biết lý do
            errs += 1
            if errs <= 3:
                print(f"  slot {slot}: {type(e).__name__}: {str(e)[:300]}")
            continue
        if not blk:
            print(f"  slot {slot}: kết quả rỗng")
            continue
        ok += 1
        for tx in blk.get("transactions", []):
            try:
                meta, msg = tx.get("meta") or {}, tx["transaction"]["message"]
                loaded = meta.get("loadedAddresses") or {}
                keys = msg["accountKeys"] + loaded.get("writable", []) + loaded.get("readonly", [])
                outer = [keys[ix["programIdIndex"]] for ix in msg["instructions"]]
                for p in set(outer):
                    txc[p] += 1
                for inner in meta.get("innerInstructions") or []:
                    caller = outer[inner["index"]] if inner["index"] < len(outer) else None
                    for ii in inner["instructions"]:
                        callee = keys[ii["programIdIndex"]]
                        if caller and callee != caller:
                            edges[(caller, callee)] += 1
            except (KeyError, IndexError, TypeError) as e:  # định dạng giao dịch lạ: bỏ qua, in mẫu đầu tiên
                bad_tx += 1
                if bad_tx == 1:
                    print(f"  giao dịch không đọc được ({type(e).__name__}: {e}); khoá message: {list(msg)[:10]}")
        if (b + 1) % 25 == 0:
            print(f"  {b + 1}/{N_BLOCKS} block; cạnh {len(edges)}; credit {rpc.meter.used}")
    con.execute("delete from cpi_edges")
    con.execute("delete from program_tx")
    e = pd.DataFrame([(a, b_, n) for (a, b_), n in edges.items()], columns=["src", "dst", "n"])
    t = pd.DataFrame(list(txc.items()), columns=["program_id", "n_tx"])
    con.execute("insert into cpi_edges select * from e")
    con.execute("insert into program_tx select * from t")
    print(f"block đọc được: {ok}/{N_BLOCKS}; cạnh CPI: {len(e)}; program xuất hiện: {len(t)}; "
          f"giao dịch bỏ qua: {bad_tx}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
