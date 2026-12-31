"""Kiểm tra key Solscan dùng được endpoint nào (5 lượt, khoảng 500 CU). Không in key.

Chạy từ scanner/: ..\\.venv\\Scripts\\python -m demo.solscan_check
"""
from .db import connect
from .guards import LimitReached
from .solscan import Solscan, SolscanUnavailable

USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


def main():
    con = connect()
    try:
        sc = Solscan(con)
    except SolscanUnavailable as e:
        raise SystemExit(str(e))
    owner = None

    def holders():
        nonlocal owner
        items = sc.token_holders(USDC, 1)
        owner = items[0]["owner"] if items else None
        return f"{len(items)} holder, lớn nhất giữ ${items[0]['value']:,.0f}" if items else "rỗng"

    checks = [
        ("token/holders (tìm vault)", holders),
        ("account/portfolio (đo tài sản)", lambda: f"tổng ${sc.portfolio(owner).get('total_value', 0):,.0f}"
         if owner else "bỏ qua"),
        ("token/meta (giá dự phòng)", lambda: f"giá USDC {sc.token_meta(USDC).get('price')}"),
        ("account/detail", lambda: f"is_oncurve={sc.account_detail(owner).get('is_oncurve')}" if owner else "bỏ qua"),
        ("account/metadata (nhãn ví, gói Level 2+)", lambda: f"nhãn: {sc.account_label(owner)!r}" if owner else "bỏ qua"),
    ]
    for name, fn in checks:
        try:
            print(f"[OK]   {name}: {fn()}")
        except SolscanUnavailable as e:
            print(f"[KHÔNG] {name}: {e}")
        except LimitReached as e:
            raise SystemExit(str(e))
        except Exception as e:  # noqa: BLE001
            print(f"[LỖI]  {name}: {type(e).__name__}: {e}")
    print(f"CU Solscan đã dùng tháng này (do code này đếm): {sc.used:,}")
    print("Bước 3l cần token/holders và account/portfolio. Thiếu metadata vẫn chạy được.")


if __name__ == "__main__":
    main()
