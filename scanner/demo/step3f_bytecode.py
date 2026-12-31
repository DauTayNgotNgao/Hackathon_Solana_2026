"""Bước 3f: chữ ký MinHash bytecode của các program xử lý sâu (deploy lại / fork), và security.txt.

security.txt (nếu program nhúng) cho tên, project_url, liên hệ, mã nguồn: một nguồn độc lập để kiểm chứng
program thuộc dự án nào (khớp tên miền project_url với url dự án trên DefiLlama). Program case study luôn được đọc.

Tải ProgramData đầy đủ theo lô 10 (getMultipleAccounts, 1 credit mỗi lô), tính chữ ký, KHÔNG lưu bytecode.
Program đã có chữ ký với cùng slot upgrade thì bỏ qua. Khoảng 300 credit cho 2.700 program.
"""
from .bytecode_hash import signature
from .cases import case_programs
from .security_txt import match_slug, parse
from .db import connect
from .fetch import get_multiple
from .guards import check_disk
from .rpc import Helius

BATCH = 10
HEADER = 45


def main():
    check_disk()
    con = connect()
    rpc = Helius(con)
    todo = con.execute("""
        select x.program_id, p.programdata, d.last_upgrade_slot
        from deep_programs x join programs p using (program_id) join programdata d using (programdata)
        left join program_bytecode b using (program_id)
        where b.program_id is null or b.upgrade_slot <> d.last_upgrade_slot
           or x.program_id not in (select program_id from program_security)
        union
        select p.program_id, p.programdata, d.last_upgrade_slot from programs p join programdata d using (programdata)
        where p.program_id in (select unnest(?))""", [sorted(case_programs())]).fetchall()
    protocols = con.execute("select slug, url from protocols").fetchall()
    n_sec = 0
    print(f"program cần tính chữ ký: {len(todo)}")
    for i in range(0, len(todo), BATCH):
        chunk = todo[i:i + BATCH]
        accs = get_multiple(rpc, [c[1] for c in chunk], batch=BATCH)
        rows = []
        for pid, pda, slot in chunk:
            acc = accs.get(pda)
            if not acc:
                continue
            elf = acc["data"][HEADER:].rstrip(b"\x00")
            sha, sig = signature(elf)
            rows.append((pid, slot, len(elf), sha, sig.tobytes() if sig is not None else None))
            sec = parse(elf) or {}
            n_sec += bool(sec)
            con.execute("insert or replace into program_security values (?, ?, ?, ?, ?, ?)",
                        [pid, sec.get("name"), sec.get("project_url"), sec.get("contacts"), sec.get("source_code"),
                         match_slug(sec, protocols)])
        if rows:
            con.executemany("insert or replace into program_bytecode values (?, ?, ?, ?, ?)", rows)
        if (i // BATCH) % 50 == 0:
            print(f"  {i + len(chunk)}/{len(todo)}; credit {rpc.meter.used}")
    n, dup = con.execute("""select count(*), count(*) - count(distinct sha256) from program_bytecode""").fetchone()
    print(f"có chữ ký: {n}; bytecode trùng hệt chương trình khác: {dup}")
    n_all, n_has, n_match = con.execute("""select count(*), count(*) filter (where name is not null or
        project_url is not null), count(matched_slug) from program_security""").fetchone()
    print(f"security.txt: lượt này đọc thấy {n_sec}; tổng {n_has} / {n_all} program có, {n_match} khớp tên miền dự án")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")
    check_disk()


if __name__ == "__main__":
    main()
