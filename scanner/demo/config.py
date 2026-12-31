"""Đọc cấu hình từ <LOCAL_DIR>/secrets/.env. Không in giá trị bí mật ra màn hình."""
import os

from dotenv import load_dotenv

from .paths import ROOT, local_dir

LOCAL_DIR = local_dir()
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

# Solscan Pro API (đo tài sản trong vault). Mọi endpoint tốn 100 CU/lượt; dừng ở SOLSCAN_STOP_AT_PERCENT.
SOLSCAN_API_KEY = os.getenv("SOLSCAN_API_KEY", "")
SOLSCAN_MONTHLY_CU = int(os.getenv("SOLSCAN_MONTHLY_CU", "150000000"))  # gói Complimentary của đội: 150 triệu CU/tháng
SOLSCAN_STOP_AT_PERCENT = int(os.getenv("SOLSCAN_STOP_AT_PERCENT", "80"))
SOLSCAN_RPM = int(os.getenv("SOLSCAN_RPM", "600"))  # gói cho 1.000 lượt/phút; chừa chỗ cho người khác dùng chung key

for d in (DATA_DIR, LOG_DIR):
    d.mkdir(parents=True, exist_ok=True)
