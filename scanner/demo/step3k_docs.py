"""Bước 3k (C5): nhãn từ tài liệu chính thức. LLM chạy LOCAL qua Ollama, 0 USD.

1. Với mỗi dự án: trang chủ (trường url của DefiLlama), các trang docs/developer/contract liên kết từ đó
   (cùng tên miền, tối đa MAX_PAGES trang), và README của các repo nhiều sao nhất trong tổ chức GitHub
   (trường github). Chỉ đọc chữ, không lưu trang.
2. Lấy mọi chuỗi base58 32-44 ký tự giải mã được thành 32 byte.
3. Ollama đọc đoạn văn quanh mỗi chuỗi và trả JSON: vai trò (program, mint, ví, khác), có phải của chính
   dự án không, và câu trích NGUYÊN VĂN. Không có Ollama thì dùng luật từ khoá (ghi llm = false).
4. Code kiểm tra: câu trích có nguyên văn trong trang; địa chỉ là account executable của BPF Upgradeable
   Loader (getMultipleAccounts theo lô 100, vài credit).
5. Ghi bảng doc_addresses, file docs_labels.csv (để tra tay 30 dòng) và seed_programs với source =
   'luat_tai_lieu'. Chạy sau step3a/step3i và trước step3b.
Biến môi trường: OLLAMA_URL (mặc định http://localhost:11434), OLLAMA_MODEL (mặc định qwen2.5:7b-instruct),
MAX_PAGES (8), DOCS_LIMIT (số dự án, 0 = tất cả).
"""
import html as htmllib
import json
import os
import re
import time
from urllib.parse import urljoin, urlparse

import base58
import httpx
import pandas as pd

from . import config
from .db import connect
from .fetch import get_multiple
from .rpc import Helius
from .solana_layout import LOADER

OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:7b-instruct")
MAX_PAGES = int(os.getenv("MAX_PAGES", "8"))
DOCS_LIMIT = int(os.getenv("DOCS_LIMIT", "0"))
B58 = re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])")
LINK_HINT = re.compile(r"doc|develop|contract|program|address|deploy|security|audit|technical|integrat|smart", re.I)
# Program dùng chung mà tài liệu của nhiều dự án nhắc tới (dự án DÙNG chứ không sở hữu)
SHARED_PROGRAMS = {"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                   "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf", "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG",
                   "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu", "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw",
                   "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
                   "BPFLoaderUpgradeab1e11111111111111111111111", "11111111111111111111111111111111",
                   "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
                   "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy", "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY",
                   "SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn"}
OWN_PHRASE = re.compile(r"program\s*id|program\s*address|address\s*program|deployed|mainnet|our\s+program|"
                        r"production\s+program|contract\s*address|programs?\s*:|"
                        r"program\W{0,3}[1-9A-HJ-NP-Za-km-z]{32,44}", re.I)
NOT_MAINNET = re.compile(r"devnet|testnet|localnet", re.I)
UA = {"User-Agent": "QuantumExposure-research/0.1 (hackathon; contact via GitHub)"}
PROMPT = """You read a short passage from the official website or GitHub of the Solana project "{name}".
Address: {addr}
Passage:
\"\"\"{ctx}\"\"\"
Answer ONLY with JSON: {{"role": "program" | "mint" | "wallet" | "other", "owned_by_project": true | false,
"quote": "<the exact sentence or table row from the passage that mentions this address, copied verbatim>"}}
"owned_by_project" is true only if the passage says this address is a program/contract OF {name} (not a program it uses)."""


def text_of(page_html):
    t = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", page_html)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", htmllib.unescape(t)).strip()


def is_pubkey(s):
    try:
        return len(base58.b58decode(s)) == 32
    except ValueError:
        return False


def addresses_in(text):
    out = {}
    for m in B58.finditer(text):
        a = m.group(0)
        if a not in out and is_pubkey(a):
            out[a] = text[max(0, m.start() - 300): m.end() + 300]
    return out


def same_site(base, link):
    b, l_ = urlparse(base).netloc.lower(), urlparse(link).netloc.lower()
    root = ".".join(b.split(".")[-2:])
    return l_ == b or l_.endswith("." + root) or "gitbook" in l_


def pages_for(client, url, github):
    """(url, text) của trang chủ, các trang docs liên kết, README GitHub."""
    out = []
    url = (url or "").strip()
    if not re.match(r"https?://[^/\s]+\.[^/\s]+", url):  # DefiLlama đôi khi ghi url rỗng, "/ " hoặc thiếu http
        url = ("https://" + url) if re.match(r"[\w-]+\.[\w.-]+", url) else ""
    if url:
        try:
            r = client.get(url)
            out.append((str(r.url), text_of(r.text)))
            links = {urljoin(str(r.url), h.strip()) for h in re.findall(r'href="([^"#]+)"', r.text)}
            host = urlparse(str(r.url)).netloc.split(".")
            links.add(f"https://docs.{'.'.join(host[-2:])}")
            cand = [l_ for l_ in links if re.match(r"https?://[^/\s]+\.", l_) and " " not in l_
                    and same_site(str(r.url), l_) and LINK_HINT.search(l_)]
            for l_ in sorted(cand)[:MAX_PAGES]:
                try:
                    rr = client.get(l_)
                    if rr.status_code == 200 and "text/html" in rr.headers.get("content-type", ""):
                        out.append((str(rr.url), text_of(rr.text)))
                except Exception:  # trang lỗi hoặc URL lạ: bỏ trang đó, không dừng cả bước
                    continue
                time.sleep(0.3)
        except Exception:
            pass
    for org in [g for g in (github or "").split(",") if g][:2]:
        try:  # API không cần token: 60 lượt/giờ, đủ cho vài chục tổ chức
            repos = client.get(f"https://api.github.com/orgs/{org}/repos", params={"per_page": 100})
            if repos.status_code == 404:
                repos = client.get(f"https://api.github.com/users/{org}/repos", params={"per_page": 100})
            items = repos.json() if repos.status_code == 200 else []
            for rp in sorted(items, key=lambda x: -x.get("stargazers_count", 0))[:5]:
                rd = client.get(f"https://raw.githubusercontent.com/{org}/{rp['name']}/HEAD/README.md")
                if rd.status_code == 200:
                    out.append((f"https://github.com/{org}/{rp['name']}", rd.text))
        except Exception:
            continue
    return out


def ask_llm(client, name, addr, ctx):
    """JSON từ Ollama; None nếu Ollama không chạy."""
    try:
        r = client.post(f"{OLLAMA_URL}/api/generate", timeout=120,
                        json={"model": OLLAMA_MODEL, "prompt": PROMPT.format(name=name, addr=addr, ctx=ctx),
                              "format": "json", "stream": False, "options": {"temperature": 0}})
        return json.loads(r.json()["response"])
    except (httpx.HTTPError, ValueError, KeyError):
        return None


def keyword_guess(addr, ctx):
    near = ctx.lower()
    role = "program" if re.search(r"program|contract", near) else "mint" if "mint" in near or "token" in near else "other"
    sent = next((s_ for s_ in re.split(r"(?<=[.!?\n|])\s", ctx) if addr in s_), ctx)
    return {"role": role, "owned_by_project": role == "program", "quote": sent.strip()}


def verify(rec, addr, page_text):
    """Câu trích phải có nguyên văn trong trang và chứa địa chỉ."""
    q = re.sub(r"\s+", " ", str(rec.get("quote") or "")).strip()
    return bool(q) and addr in q and q in page_text


def main():
    con = connect()
    rpc = Helius(con)
    protos = con.execute("select slug, name, url, github from protocols order by tvl_solana desc").df()
    if DOCS_LIMIT:
        protos = protos.head(DOCS_LIMIT)
    client = httpx.Client(timeout=20, follow_redirects=True, headers=UA)
    use_llm = ask_llm(client, "test", "11111111111111111111111111111111", "System program 11111111111111111111111111111111") is not None
    print(f"Ollama: {'có, model ' + OLLAMA_MODEL if use_llm else 'không chạy -> dùng luật từ khoá'}")
    rows = []
    for k, r in enumerate(protos.itertuples(), 1):
        try:
            pages = pages_for(client, r.url, r.github)
        except Exception as e:  # một dự án lỗi không làm dừng cả bước
            print(f"  bỏ qua {r.slug}: {type(e).__name__}: {str(e)[:100]}")
            continue
        for url, txt in pages:
            for addr, ctx in addresses_in(txt).items():
                rec = (ask_llm(client, r.name, addr, ctx) if use_llm else None) or keyword_guess(addr, ctx)
                rows.append((r.slug, addr, url, rec.get("role"), bool(rec.get("owned_by_project")),
                             str(rec.get("quote") or "")[:500], use_llm, verify(rec, addr, txt)))
        if k % 20 == 0:
            print(f"  {k}/{len(protos)} dự án; địa chỉ tìm thấy {len(rows)}")
    df = pd.DataFrame(rows, columns=["slug", "address", "url", "role", "owned", "quote", "llm", "quote_ok"])
    df = df.drop_duplicates(["slug", "address"])
    accs = get_multiple(rpc, list(df.address.unique()), data_slice={"offset": 0, "length": 0})
    df["executable"] = [bool(accs.get(a_)) and accs[a_]["executable"] and accs[a_]["owner"] == LOADER for a_ in df.address]
    con.execute("create or replace table doc_addresses as select * from df")
    # Lọc trước khi thành nhãn luật:
    # - program dùng chung (Token, Squads, Jupiter...) hoặc được tài liệu của >= 2 tổ chức nhắc tới: dự án chỉ DÙNG
    # - câu trích nói devnet/testnet
    # - không có Ollama: chỉ nhận câu trích có cụm "program id", "deployed", "mainnet"... (luật từ khoá dễ nhầm)
    # - adapter DefiLlama đã gán program cho tổ chức khác
    org = {r_[0]: (re.sub(r"^www\.", "", urlparse(r_[1] or "").netloc) or r_[0]) for r_ in
           con.execute("select slug, url from protocols").fetchall()}
    df["org"] = df.slug.map(org)
    n_org = df.groupby("address").org.nunique()
    adapter_org = {a_: {org.get(s_) for s_ in g_} for a_, g_ in pd.DataFrame(
        con.execute("select program_id, slug from seed_programs where source <> 'luat_tai_lieu'").fetchall(),
        columns=["a", "s"]).groupby("a").s}
    df["ly_do_loai"] = ""
    df.loc[df.address.isin(SHARED_PROGRAMS) | (df.address.map(n_org) >= 2), "ly_do_loai"] = "program dùng chung"
    df.loc[df.quote.str.contains(NOT_MAINNET), "ly_do_loai"] = "không phải mainnet"
    if not use_llm:
        df.loc[~df.quote.str.contains(OWN_PHRASE) & (df.ly_do_loai == ""), "ly_do_loai"] = "không có cụm sở hữu"
    df.loc[[bool(adapter_org.get(a_)) and o_ not in adapter_org[a_] for a_, o_ in zip(df.address, df.org)],
           "ly_do_loai"] = "adapter gán cho tổ chức khác"
    ok = df[df.executable & df.quote_ok & df.owned & (df.role == "program") & (df.ly_do_loai == "")]
    con.execute("delete from seed_programs where source = 'luat_tai_lieu'")
    con.executemany("insert or ignore into seed_programs values (?, ?, 'luat_tai_lieu')",
                    list(zip(ok.slug, ok.address)))
    adapter = {r_[0] for r_ in con.execute("select program_id from seed_programs where source <> 'luat_tai_lieu'").fetchall()}
    rv = df[df.executable & (df.role == "program")]
    rv.assign(nhan_luat=rv.index.isin(ok.index), trung_adapter=rv.address.isin(adapter),
              solscan="https://solscan.io/account/" + rv.address, dung="", ghi_chu=""
              ).to_csv(config.DATA_DIR / "docs_labels.csv", index=False, encoding="utf-8-sig")
    print(f"địa chỉ trong tài liệu: {len(df)}; là program: {int(df.executable.sum())}; "
          f"thành nhãn luat_tai_lieu: {len(ok)} ({int(ok.address.isin(adapter).sum())} trùng adapter)")
    print("tra tay 30 dòng ngẫu nhiên trong docs_labels.csv trước khi tin nguồn này")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
