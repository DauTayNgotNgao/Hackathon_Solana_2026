"""Bước 3g: lịch sử ký upgrade. Ví nào đã ký các giao dịch gần nhất trên account ProgramData.

Một đội thường dùng cùng một ví (hoặc cùng thành viên multisig) để upgrade nhiều program của mình.
Mỗi program: 1 credit getSignaturesForAddress + tối đa MAX_UPGRADE_TX credit getTransaction.
"""
import os
from datetime import datetime, timezone

from .db import connect
from .rpc import Helius

MAX_UPGRADE_TX = int(os.getenv("MAX_UPGRADE_TX", "5"))


def main():
    con = connect()
    rpc = Helius(con)
    todo = con.execute("""
        select x.program_id, p.programdata from deep_programs x join programs p using (program_id)
        where x.program_id not in (select distinct program_id from program_upgrade_signers)""").fetchall()
    print(f"program cần đọc lịch sử: {len(todo)}; credit ước tính ~{len(todo) * (1 + MAX_UPGRADE_TX)}")
    for k, (pid, pda) in enumerate(todo, 1):
        try:
            sigs = rpc.call("getSignaturesForAddress", [pda, {"limit": MAX_UPGRADE_TX}])
        except RuntimeError:
            continue
        rows = []
        for s in sigs:
            try:
                tx = rpc.call("getTransaction", [s["signature"],
                                                 {"encoding": "json", "maxSupportedTransactionVersion": 1}])
            except RuntimeError:
                continue
            if not tx:
                continue
            try:
                msg = tx["transaction"]["message"]
                n_sign = msg["header"]["numRequiredSignatures"]
            except (KeyError, TypeError):
                continue
            t = datetime.fromtimestamp(s["blockTime"], tz=timezone.utc) if s.get("blockTime") else None
            for signer in msg["accountKeys"][:n_sign]:
                rows.append((pid, s["signature"], s["slot"], t, signer))
        if rows:
            con.executemany("insert into program_upgrade_signers values (?, ?, ?, ?, ?)", rows)
        if k % 200 == 0:
            print(f"  {k}/{len(todo)}; credit {rpc.meter.used}")
    n = con.execute("select count(distinct program_id), count(distinct signer) from program_upgrade_signers").fetchone()
    print(f"program có lịch sử ký: {n[0]}; số ví ký khác nhau: {n[1]}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
