"""Đọc security.txt nhúng trong bytecode program (chuẩn solana-security-txt) và khớp với dự án."""
from urllib.parse import urlparse

BEGIN = b"=======BEGIN SECURITY.TXT V1=======\x00"
END = b"=======END SECURITY.TXT V1=======\x00"


def parse(elf: bytes):
    """-> dict các trường (name, project_url, contacts, source_code, ...) hoặc None nếu không có."""
    a = elf.find(BEGIN)
    if a < 0:
        return None
    b = elf.find(END, a)
    if b < 0:
        return None
    parts = elf[a + len(BEGIN):b].split(b"\x00")
    out = {}
    for k, v in zip(parts[0::2], parts[1::2]):
        try:
            out[k.decode()] = v.decode(errors="replace")
        except UnicodeDecodeError:
            continue
    return out or None


def domain(url):
    if not url:
        return None
    host = urlparse(url if "//" in url else "https://" + url).hostname or ""
    host = host.lower().removeprefix("www.")
    parts = host.split(".")
    return ".".join(parts[-2:]) if len(parts) >= 2 else host or None


def match_slug(sec, protocols):
    """protocols: [(slug, url)]. Khớp theo tên miền gốc của project_url. -> slug hoặc None (hoặc nhiều thì None)."""
    d = domain((sec or {}).get("project_url"))
    if not d:
        return None
    hits = [s for s, u in protocols if domain(u) == d]
    return hits[0] if len(hits) == 1 else None
