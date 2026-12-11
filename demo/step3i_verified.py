"""Bước 3i: thêm nhãn chuẩn từ OtterSec Verified Builds (verify.osec.io, miễn phí, không tốn credit Helius).

Program đã "verified build" được upgrade authority của nó khai báo repo GitHub, và OtterSec kiểm tra bytecode
build từ repo đó khớp với bytecode on-chain. Tên tổ chức GitHub (vd. orca-so) được so với dự án DefiLlama
(trường github, tên miền website). Khớp được -> thêm vào seed_programs với source = 'osec_verify'.
Chạy sau step3a (step3a xoá và dựng lại seed_programs) và trước step3b.
"""
import re
import time

import httpx
import pandas as pd

from .db import connect

API = "https://verify.osec.io"


def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def org_keys(slug, name, url, github):
    """Các chuỗi có thể là tên tổ chức GitHub của dự án."""
    host = re.sub(r"^www\.", "", re.sub(r"^https?://", "", url or "").split("/")[0].lower())
    parts = host.split(".")
    base = ".".join(parts[-2:]) if len(parts) >= 2 else host  # app.meteora.ag -> meteora.ag
    full = {norm(g) for g in (github or "").split(",") if g} | ({norm(base)} if base else set())
    label = norm(parts[-2]) if len(parts) >= 2 else ""  # meteora
    return full, label


def main():
    con = connect()
    con.execute("""create table if not exists verified_builds (
        program_id varchar primary key, repo_url varchar, org varchar, is_verified boolean, slugs varchar)""")
    cli = httpx.Client(timeout=30)
    ids, page = [], 1
    while True:
        r = cli.get(f"{API}/verified-programs/{page}").json()
        ids += r.get("verified_programs") or []
        if not r.get("meta", {}).get("has_next_page"):
            break
        page += 1
        time.sleep(0.3)
    known = {r[0] for r in con.execute("select program_id from programs").fetchall()}
    ids = [p for p in dict.fromkeys(ids) if p in known]
    print(f"program verified trên OtterSec (là program upgradeable trong dữ liệu): {len(ids)}")

    protos = con.execute("select slug, name, url, github from protocols").df()
    keys = [(s, *org_keys(s, n, u, g)) for s, n, u, g in zip(protos.slug, protos.name, protos.url, protos.github)]
    rows = []
    for k, pid in enumerate(ids, 1):
        try:
            st = cli.get(f"{API}/status/{pid}").json()
        except Exception:
            continue
        repo = st.get("repo_url") or ""
        m = re.match(r"https?://github\.com/([^/]+)", repo)
        org = norm(m.group(1)) if m else ""
        slugs = [s for s, full, label in keys
                 if org and (org in full or (len(label) >= 4 and org.startswith(label)))]
        rows.append((pid, repo, org, bool(st.get("is_verified")), ",".join(slugs)))
        time.sleep(0.2)
        if k % 100 == 0:
            print(f"  {k}/{len(ids)}")
    df = pd.DataFrame(rows, columns=["program_id", "repo_url", "org", "is_verified", "slugs"])
    con.execute("insert or replace into verified_builds select * from df")

    seeds = [(s, p) for p, s_, v in zip(df.program_id, df.slugs, df.is_verified) if v and s_ for s in s_.split(",")]
    sd = pd.DataFrame(seeds, columns=["slug", "program_id"])
    before = con.execute("select count(distinct program_id) from seed_programs").fetchone()[0]
    con.execute("insert or ignore into seed_programs select slug, program_id, 'osec_verify' from sd")
    after = con.execute("select count(distinct program_id) from seed_programs").fetchone()[0]
    print(f"khớp được dự án: {df.slugs.ne('').sum()} program; program hạt giống {before} -> {after}")
    print(df[df.slugs != ""].groupby("slugs").size().sort_values(ascending=False).head(15).to_string())


if __name__ == "__main__":
    main()
