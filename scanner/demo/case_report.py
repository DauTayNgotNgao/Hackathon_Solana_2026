"""Báo cáo một trang cho từng protocol case study, để gửi riêng cho developer của họ góp ý.

Một trang gồm: khoá nào điều khiển từng program, tiền đã đo (kèm slot, vault lớn nhất), phần chưa đo,
kết quả kiểm chứng, Authority Guard xử lý thế nào, giới hạn, và ba câu hỏi cho đội của protocol.
Đọc risk_scores.csv, validation.csv và DuckDB (vaults, vault_runs). Ghi local/data/cases/<case>.html. 0 credit.
"""
import html

import duckdb
import pandas as pd

from . import config
from .cases import CASES
from .resolver import hours

QUESTIONS = [
    "Danh sách khoá, program và vault này có đúng không?",
    "Nếu một khoá ký bị lộ, đội phát hiện và phản ứng bằng cách nào?",
    "Điều gì khiến đội không muốn chuyển quyền vào một Guard?",
]
LIMITS = [
    "Authority Guard chưa được audit.",
    "Vector và verifier Falcon mà Guard dùng vẫn nâng cấp được bằng multisig Ed25519 của Blueshift.",
    "Mô phỏng tấn công chạy trên bản fork mainnet ở máy local, khoá thật được thay bằng khoá test: không phải lỗ hổng "
    "của protocol, không gửi gì lên mainnet.",
    "Vì vậy nhóm chỉ xin góp ý, chưa mời protocol chuyển quyền thật.",
]
NOT_INCLUDED = ["SOL gốc trong account của program", "tài sản đang stake", "tiền gửi sang program khác",
                "token không có giá DefiLlama tin cậy (thường là token kém thanh khoản): chỉ phía token thanh khoản "
                "của mỗi pool được cộng, nên số đo là cận dưới"]


def usd(x):
    if x is None or pd.isna(x):
        return "–"
    for unit, d in (("tỷ", 1e9), ("triệu", 1e6), ("nghìn", 1e3)):
        if abs(x) >= d:
            return f"${x / d:,.1f} {unit}"
    return f"${x:,.0f}"


def e(x):
    return html.escape("" if x is None or (isinstance(x, float) and pd.isna(x)) else str(x))


def money_text(v, status):
    if status == "measured":
        return usd(v)
    if status == "partial":
        return f"ít nhất {usd(v)}"
    if status == "needs_review":
        return f"{usd(v)} (cần xem lại)"
    return "chưa đo"


def guard_text(row):
    delay = row.get("delay_s") or 0
    without = ("kẻ có đủ khoá thay code ngay lập tức" if delay < 86_400 else
               f"kẻ có đủ khoá thay được code sau {hours(delay)} chờ, nếu không ai phát hiện và chặn")
    return (f"Không có Guard: {without}. Có Guard: mọi lệnh của operator chờ ít nhất 24 giờ; guardian Falcon-512 "
            f"huỷ được lệnh của kẻ tấn công và bật lockdown, rồi phục hồi bằng operator mới.")


def page(key, case, rows, runs, vaults, checks, snap_time):
    progs = rows[(rows.authority_type == "upgrade") & (rows.target.isin(list(case["programs"])))]
    total = float(progs.v_direct.fillna(0).sum()) if len(progs) else 0.0  # cùng số với bảng bên dưới
    trs = []
    for _, r in progs.iterrows():
        cfg = case["programs"][r.target]
        run = runs.get(r.target, {})
        top = vaults[vaults.program_id == r.target].nlargest(3, "value_usd")
        top_txt = "<br>".join(f"<code>{e(v.vault)}</code> {usd(v.value_usd)}" for v in top.itertuples()) or "–"
        trs.append(f"""<tr><td><b>{e(cfg['name'])}</b><br><code>{e(r.target)}</code></td>
<td><code>{e(r.key)}</code><br>{e(r.structure)}</td>
<td>{e(int(r.q_keys)) if pd.notna(r.q_keys) else 'chưa biết'} chữ ký Ed25519<br>chờ {e(hours(r.delay_s))}
{'<br>có người ký Falcon' if str(r.pq_signer) == 'True' else ''}</td>
<td>{money_text(r.v_direct, r.v_status)}<br><small>{e(run.get('n_vaults'))} vault, slot {e(run.get('slot_start'))}–{e(run.get('slot_end'))},
cách tìm: {e(cfg['strategy'])}</small></td><td><small>{top_txt}</small></td><td>{e(r.tier)}</td></tr>""")
    tvl = progs.v_upper.dropna().max() if len(progs) else None
    cov = total / tvl if tvl else None
    chk = "".join(f"<tr><td>{e(c.program or 'cả dự án')}</td><td>{e(c.check)}</td><td>{e(c.result)}</td>"
                  f"<td>{e(c.detail)}</td></tr>" for c in checks.itertuples())
    guard = "".join(f"<li><b>{e(case['programs'][r.target]['name'])}</b>: {e(guard_text(r._asdict()))}</li>"
                    for r in progs.itertuples())
    return f"""<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(case['name'])}: khoá và tiền theo program</title>
<style>body{{font-family:system-ui,sans-serif;max-width:1000px;margin:auto;padding:16px;color:#1d1d1f;background:#fff}}
table{{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 18px}}td,th{{border-bottom:1px solid #e3e3e3;padding:6px;text-align:left;vertical-align:top}}
th{{background:#f6f6f6}}code{{font-size:11px;word-break:break-all}}.note{{color:#555;font-size:13px}}</style></head><body>
<h1>{e(case['name'])}: khoá nào điều khiển program, và bao nhiêu tiền thực sự bị ảnh hưởng</h1>
<p class="note">Đo lúc {e(snap_time or "–")}. Số dư đọc bằng RPC tại slot ghi trong bảng; giá từ DefiLlama. Bản nháp gửi riêng đội
{e(case['name'])} để góp ý, chưa công bố.</p>
<p>Đã đo <b>{usd(total)}</b> trong vault do PDA của chính các program dưới đây ký{f", bằng {cov:.0%} TVL DefiLlama ({usd(tvl)})" if cov else ""}.
{f"Phần chưa đo: khoảng {usd(tvl - total)}." if tvl and tvl > total else ""}</p>
<table><thead><tr><th>Program</th><th>Khoá điều khiển</th><th>Khó chiếm đến đâu</th><th>Tiền đã đo</th><th>Vault lớn nhất</th><th>Hạng</th></tr></thead>
<tbody>{''.join(trs)}</tbody></table>
<p class="note">Hạng Đỏ: từ 1 triệu USD đã đo và khoá là ví đơn hoặc multisig chờ dưới 24 giờ. "Chưa đo" không bao giờ xếp Đỏ.
Multisig không loại bỏ rủi ro lượng tử, chỉ tăng số khoá phải phá; time lock chỉ có ích khi có người phát hiện và chặn.</p>
<h2>Chưa tính trong số đo</h2><ul>{''.join(f"<li>{e(x)}</li>" for x in NOT_INCLUDED)}</ul>
<h2>Kiểm chứng</h2><table><thead><tr><th>Đối tượng</th><th>Kiểm tra</th><th>Kết quả</th><th>Chi tiết</th></tr></thead><tbody>{chk}</tbody></table>
<h2>Authority Guard xử lý thế nào</h2><ul>{guard}</ul>
<h2>Giới hạn</h2><ul>{''.join(f"<li>{e(x)}</li>" for x in LIMITS)}</ul>
<h2>Câu hỏi cho đội {e(case['name'])}</h2><ol>{''.join(f"<li>{e(q)}</li>" for q in QUESTIONS)}</ol>
</body></html>"""


def main():
    data = config.DATA_DIR
    rows = pd.read_csv(data / "risk_scores.csv", encoding="utf-8-sig")
    vpath = data / "validation.csv"
    checks = pd.read_csv(vpath, encoding="utf-8-sig") if vpath.exists() else pd.DataFrame(
        columns=["case", "program_id", "program", "check", "result", "detail"])
    con = duckdb.connect(str(config.DB_PATH), read_only=True)
    vaults_all = con.execute("select * from vaults").df()
    runs_all = con.execute("select * from vault_runs").df()
    meta = dict(con.execute("select k, v from run_meta").fetchall())
    con.close()
    out_dir = data / "cases"
    out_dir.mkdir(exist_ok=True)
    for key, case in CASES.items():
        runs = {r["program_id"]: r for r in runs_all[runs_all.case_key == key].to_dict("records")}
        p = page(key, case, rows, runs, vaults_all[vaults_all.case_key == key],
                 checks[checks.case == case["name"]], meta.get("vault_time"))
        (out_dir / f"{key}.html").write_text(p, encoding="utf-8")
        print(f"đã ghi {out_dir / (key + '.html')}")


if __name__ == "__main__":
    main()
