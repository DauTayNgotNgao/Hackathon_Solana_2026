"""MinHash cho bytecode sBPF: nhận ra program deploy lại (giống hệt) hoặc fork (giống phần lớn)."""
import hashlib

import numpy as np

NUM_PERM = 128
_M1 = np.uint64(0xBF58476D1CE4E5B9)
_M2 = np.uint64(0x94D049BB133111EB)
_SEEDS = np.random.default_rng(7).integers(1, 2**63 - 1, NUM_PERM, dtype=np.uint64)


def _mix(x):
    with np.errstate(over="ignore"):
        x = (x ^ (x >> np.uint64(30))) * _M1
        x = (x ^ (x >> np.uint64(27))) * _M2
        return x ^ (x >> np.uint64(31))


def signature(elf: bytes):
    """Shingle = 4 lệnh sBPF liên tiếp (mỗi lệnh 8 byte). Trả về (sha256, chữ ký 128 số uint64)."""
    sha = hashlib.sha256(elf).hexdigest()
    w = np.frombuffer(elf[: len(elf) // 8 * 8], dtype="<u8")
    if len(w) < 8:
        return sha, None
    with np.errstate(over="ignore"):
        sh = _mix(w[:-3]) ^ _mix(w[1:-2] + np.uint64(1)) ^ _mix(w[2:-1] + np.uint64(2)) ^ _mix(w[3:] + np.uint64(3))
    sh = np.unique(sh)
    sig = np.array([_mix(sh ^ s).min() for s in _SEEDS], dtype=np.uint64)
    return sha, sig


def similarity(a, b) -> float:
    """Ước lượng Jaccard giữa hai tập shingle."""
    if a is None or b is None:
        return 0.0
    return float((a == b).mean())
