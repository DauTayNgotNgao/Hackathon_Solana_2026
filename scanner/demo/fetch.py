"""Đọc nhiều account một lúc: getMultipleAccounts theo lô 100 (1 credit mỗi lô)."""
import base64

import base58

BATCH = 100


def is_pubkey(a) -> bool:
    try:
        return isinstance(a, str) and len(base58.b58decode(a)) == 32
    except ValueError:
        return False


def get_multiple(rpc, addresses, data_slice=None, batch=BATCH):
    """Trả về dict địa chỉ -> {owner, executable, lamports, data(bytes)} hoặc None nếu không tồn tại."""
    out = {}
    addresses = list(dict.fromkeys(addresses))
    bad = [a for a in addresses if not is_pubkey(a)]
    if bad:  # DefiLlama đôi khi ghi địa chỉ sai định dạng: bỏ qua thay vì làm hỏng cả lô
        print(f"  bỏ {len(bad)} địa chỉ không hợp lệ, vd. {str(bad[0])[:60]!r}")
        out.update({a: None for a in bad})
        addresses = [a for a in addresses if a not in set(bad)]
    for i in range(0, len(addresses), batch):
        chunk = addresses[i:i + batch]
        cfg = {"encoding": "base64"}
        if data_slice is not None:
            cfg["dataSlice"] = data_slice
        res = rpc.call("getMultipleAccounts", [chunk, cfg])
        for addr, acc in zip(chunk, res["value"]):
            if acc is None:
                out[addr] = None
            else:
                out[addr] = {
                    "owner": acc["owner"],
                    "executable": acc["executable"],
                    "lamports": acc["lamports"],
                    "data": base64.b64decode(acc["data"][0]) if acc.get("data") else b"",
                }
    return out
