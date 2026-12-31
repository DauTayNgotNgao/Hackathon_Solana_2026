"""Chặn chi phí và dung lượng: dừng trước khi vượt giới hạn."""
from pathlib import Path

from . import config


class LimitReached(RuntimeError):
    pass


def folder_size_gb(path: Path) -> float:
    total = 0
    for p in path.rglob("*"):
        if p.is_file():
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total / 1024**3


def check_disk() -> float:
    used = folder_size_gb(config.LOCAL_DIR)
    if used >= config.DISK_STOP_GB:
        raise LimitReached(f"Thư mục local đã dùng {used:.1f} GB, vượt giới hạn {config.DISK_STOP_GB} GB")
    if used >= config.DISK_WARN_GB:
        print(f"[cảnh báo] thư mục local đã dùng {used:.1f} GB")
    return used
