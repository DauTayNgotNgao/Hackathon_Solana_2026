"""Đọc nhiều account một lúc: getMultipleAccounts theo lô 100 (1 credit mỗi lô)."""
import base64

BATCH = 100


def get_multiple(rpc, addresses, data_slice=None, batch=BATCH):
    """Trả về dict địa chỉ -> {owner, executable, lamports, data(bytes)} hoặc None nếu không tồn tại."""
    out = {}
    addresses = list(dict.fromkeys(addresses))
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
