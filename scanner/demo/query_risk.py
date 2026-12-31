"""Tra upgrade authority trong snapshot báo cáo. CLI chỉ đọc file JSON do bước 5 xuất."""

import argparse
import json
from pathlib import Path

from solders.pubkey import Pubkey

from .paths import local_dir

SNAPSHOT_FILE = "program_risk.json"
SNAPSHOT_VERSION = 2  # 2: tách control (khó chiếm) và impact (ảnh hưởng), docs/data-contract.md


def query_program_risk(program_id: str | None, *, data_dir: Path | None = None) -> dict:
    """Trả kết quả JSON từ một snapshot bước 5, không sửa dữ liệu hoặc gọi RPC."""
    result = dict.fromkeys(("program_id", "authority_type", "key", "tier", "control", "impact", "evidence",
                            "snapshot"))
    result["missing_reasons"] = []
    try:
        result["program_id"] = str(Pubkey.from_string(program_id))
    except (ValueError, TypeError):
        return {**result, "assessment_status": "invalid_input"}

    directory = Path(data_dir) if data_dir is not None else local_dir() / "data"
    try:
        payload = json.loads((directory / SNAPSHOT_FILE).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {**result, "assessment_status": "missing_snapshot", "missing_reasons": ["missing_snapshot"]}
    except (OSError, UnicodeError, json.JSONDecodeError):
        return {**result, "assessment_status": "invalid_snapshot", "missing_reasons": ["invalid_snapshot"]}

    if (not isinstance(payload, dict) or isinstance(payload.get("version"), bool)
            or payload.get("version") != SNAPSHOT_VERSION
            or not isinstance(payload.get("snapshot"), dict) or not isinstance(payload.get("programs"), dict)):
        return {**result, "assessment_status": "invalid_snapshot", "missing_reasons": ["invalid_snapshot"]}
    result["snapshot"] = payload["snapshot"]
    program = payload["programs"].get(result["program_id"])
    if program is None:
        return {**result, "assessment_status": "not_found"}
    return {**result, **program}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("program_id", metavar="PROGRAM_ID", nargs="?")
    args = parser.parse_args()
    result = query_program_risk(args.program_id)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    return {"invalid_input": 2, "missing_snapshot": 3, "invalid_snapshot": 3}.get(result["assessment_status"], 0)


if __name__ == "__main__":
    raise SystemExit(main())
