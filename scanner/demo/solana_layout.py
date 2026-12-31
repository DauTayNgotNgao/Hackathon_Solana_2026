"""Giải mã account của BPF Upgradeable Loader (UpgradeableLoaderState, bincode little-endian)."""
import base64
import struct

import base58

LOADER = "BPFLoaderUpgradeab1e11111111111111111111111"
TAG_PROGRAM = 2
TAG_PROGRAMDATA = 3
# Program account: tag u32 (4) + programdata pubkey (32) = 36 byte
PROGRAM_SIZE = 36
# ProgramData header: tag u32 (4) + slot u64 (8) + Option tag u8 (1) + pubkey (32) = 45 byte
PROGRAMDATA_HEADER = 45


def tag_filter(tag: int) -> dict:
    return {"memcmp": {"offset": 0, "bytes": base58.b58encode(struct.pack("<I", tag)).decode()}}


def decode_program_slice(b64: str) -> str:
    """dataSlice offset 4, length 32 -> địa chỉ ProgramData."""
    raw = base64.b64decode(b64)
    if len(raw) != 32:
        raise ValueError(f"cần 32 byte, nhận {len(raw)}")
    return base58.b58encode(raw).decode()


def decode_programdata_slice(b64: str) -> tuple[int, str | None]:
    """dataSlice offset 4, length 41 -> (slot nâng cấp gần nhất, upgrade authority hoặc None)."""
    raw = base64.b64decode(b64)
    if len(raw) != 41:
        raise ValueError(f"cần 41 byte, nhận {len(raw)}")
    slot = struct.unpack_from("<Q", raw, 0)[0]
    has_auth = raw[8]
    if has_auth == 0:
        return slot, None  # program đã immutable
    return slot, base58.b58encode(raw[9:41]).decode()
