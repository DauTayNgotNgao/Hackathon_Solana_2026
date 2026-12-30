# Chi phí của Authority Guard: guardian Ed25519 và guardian Falcon-512

Đo ngày 29/12/2026 trên bản production của Guard (commit `7fc7a49`, SHA-256 `c9a5d8b8…`, code program không
đổi đến nay), Vector 2.0 và verifier Falcon-512 0.1.0-rc.2, chạy trong Mollusk. Không dùng mạng, 0 credit.

**Cập nhật 30/12/2026:** đo lại sau khi thêm `fast_track_threshold`. CU của Guard tăng dưới 70 CU mỗi lệnh, `init_guard` dài
thêm 1 byte, cỡ giao dịch của guardian không đổi. Guard thành 274 byte (0,002798 SOL), Proposal 334 byte (0,003216 SOL).
Các bảng dưới giữ số đo ngày 29/12.

## Tóm tắt

- Một lệnh của guardian Falcon tốn **khoảng 169K–189K CU**, vẫn dưới 14% giới hạn 1,4 triệu CU của giao dịch.
  Phần lớn là verifier Falcon: **163K–173K CU mỗi chữ ký** (trung bình 170K, đo trên 25 chữ ký).
  Phần Guard chỉ 2K–9K CU, như khi guardian dùng Ed25519.
- Mỗi lệnh của guardian là **một giao dịch, một chữ ký Ed25519 của fee payer**. Phí cơ bản 5.000 lamport
  (0,000005 SOL), như giao dịch thường. Vector ký thay guardian qua CPI nên không thêm chữ ký nào.
- Giao dịch lớn hơn: **1.069–1.202 byte** so với 211–343 byte khi dùng Ed25519. Lệnh lớn nhất
  (`propose` của guardian) còn dư 30 byte so với giới hạn 1.232 byte. Muốn thêm lệnh priority fee thì phải
  dùng address lookup table hoặc giao dịch v1.
- Cả kịch bản cứu hộ (lockdown, đề xuất chuyển quyền, approve thứ hai, thực thi) tốn **4 giao dịch, 0,00002 SOL
  phí cơ bản**. Rent đặt cọc (lấy lại được) khoảng 0,0032 SOL cho mỗi Proposal.

## Bảng đo

Kịch bản: Guard có 2 guardian, ngưỡng 2. Operator (Ed25519) đề xuất; guardian approve rồi huỷ. Khoá operator bị
lộ: guardian lockdown, đề xuất chuyển upgrade authority của program về ví an toàn, guardian thứ hai approve, hết
thời gian chờ thì thực thi. Chạy hai lần: guardian là ví Ed25519, rồi guardian là khoá Falcon qua Vector.

| Lệnh | Ed25519: CU | Byte | Falcon: CU | Byte | Chữ ký Ed25519 (cả hai) |
|---|---:|---:|---:|---:|---:|
| init_guard (2 guardian, ngưỡng 2) | 8.875 | 370 | 10.375 | 370 | 1 |
| propose của operator | 13.435 | 279 | 8.935 | 279 | 1 |
| approve (guardian) | 2.673 | 244 | 169.292 | 1.102 | 1 |
| cancel (guardian) | 2.675 | 244 | 179.236 | 1.102 | 1 |
| lockdown (guardian) | 2.053 | 211 | 168.605 | 1.069 | 1 |
| propose của guardian (SetProgramAuthority) | 9.092 | 343 | 189.114 | 1.202 | 1 |
| approve (guardian thứ hai) | 2.826 | 244 | 179.462 | 1.102 | 1 |
| execute SetProgramAuthority (ai gửi cũng được) | 20.086 | 408 | 14.086 | 408 | 1 |

Trong một giao dịch Falcon, CU chia như sau (ví dụ approve thứ hai):

| Phần | CU |
|---|---:|
| Verifier Falcon-512 (`Fa1con512…`), kiểm chữ ký | 173.185 |
| Vector `Advance` (đổi nonce, chống phát lại) | 1.484 |
| Vector `Passthrough` (gọi Guard bằng PDA của guardian) | 4.793, gồm cả Guard 2.826 |

Rent (đặt cọc một lần, lấy lại được khi đóng account):

| Account | Cỡ | Rent |
|---|---:|---:|
| Guard | 273 byte | 0,002791 SOL |
| Proposal SetProgramAuthority | 332 byte | 0,003202 SOL |
| Tài khoản Vector của một guardian Falcon | 1.136 byte | 0,008797 SOL |

## Đọc bảng

- **Những dòng mà hai bên làm cùng một việc vẫn lệch nhau theo bội số của 1.500 CU** (init_guard, propose của
  operator, execute). Đó là do Anchor tìm bump của PDA: mỗi bump thử trượt tốn khoảng 1.500 CU, và số lần thử
  phụ thuộc vào địa chỉ, mà địa chỉ thì sinh ngẫu nhiên mỗi lần chạy. Không phải do Falcon.
- **CU của verifier Falcon thay đổi theo chữ ký** (163K–173K), vì Falcon ký có yếu tố ngẫu nhiên.
- **Mollusk không kiểm chữ ký Ed25519 của giao dịch.** Trên mạng thật, việc này do runtime làm và không tính vào
  CU của program. Bảng chỉ có CU của program.
- **Phí cơ bản** tính theo 5.000 lamport mỗi chữ ký, chưa có priority fee. Khi mạng đông, priority fee tính theo
  CU, nên lệnh Falcon (khoảng 180K CU) sẽ trả priority fee cao hơn lệnh Ed25519 (khoảng 3K CU) cùng mức giá. Với
  mức giá 10.000 micro-lamport/CU, phần thêm là khoảng 1.800 lamport (0,0000018 SOL) mỗi lệnh.
- **Ai trả tiền:** operator dùng ví Ed25519 như bình thường, không đổi gì. Chỉ guardian (những lệnh hiếm khi
  dùng: lockdown, cứu hộ, duyệt) mới chịu thêm CU và byte.

## Chạy lại

```bash
# WSL. Cần bản build của Guard và ./tests/authority-guard-falcon/build-fixtures.sh (verifier Falcon).
GUARD_SO=<đường dẫn authority_guard.so> cargo test --release \
  --manifest-path tests/authority-guard-falcon/Cargo.toml --test cost -- --nocapture
```

Không đặt `GUARD_SO` thì test dùng `target/deploy/authority_guard.so` của `anchor build`. Test tự kiểm:
mọi lệnh dưới 1,4 triệu CU; approve, cancel và lockdown qua Falcon vừa giao dịch legacy và chỉ cần một chữ ký.
