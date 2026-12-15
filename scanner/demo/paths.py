"""Đường dẫn dữ liệu dùng được cả khi chỉ đọc."""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # scanner/demo/paths.py -> gốc repo


def local_dir():
    path = Path(os.getenv("LOCAL_DIR", "local"))
    return path if path.is_absolute() else (ROOT / path).resolve()
