"""Đọc cấu hình từ <LOCAL_DIR>/secrets/.env. Không in giá trị bí mật ra màn hình."""
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]  # scanner/demo/config.py -> goc repo
_local = Path(os.getenv("LOCAL_DIR", "local"))
LOCAL_DIR = _local if _local.is_absolute() else (ROOT / _local).resolve()
load_dotenv(LOCAL_DIR / "secrets" / ".env")

DATA_DIR = LOCAL_DIR / "data"
LOG_DIR = LOCAL_DIR / "logs"
DB_PATH = DATA_DIR / "demo.duckdb"

HELIUS_API_KEY = os.getenv("HELIUS_API_KEY", "")
MONTHLY_CREDIT_LIMIT = int(os.getenv("HELIUS_MONTHLY_CREDIT_LIMIT", "1000000"))
STOP_AT_PERCENT = int(os.getenv("HELIUS_STOP_AT_PERCENT", "80"))
DISK_WARN_GB = float(os.getenv("DISK_WARN_GB", "40"))
DISK_STOP_GB = float(os.getenv("DISK_STOP_GB", "50"))
# 0 = không giới hạn (chạy demo thật trên máy mạnh); máy viết code đặt 100
SAMPLE_LIMIT = int(os.getenv("SAMPLE_LIMIT", "0"))
TOP_PROTOCOLS = int(os.getenv("TOP_PROTOCOLS", "100"))

for d in (DATA_DIR, LOG_DIR):
    d.mkdir(parents=True, exist_ok=True)
