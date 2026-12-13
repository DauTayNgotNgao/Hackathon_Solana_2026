# Cách làm việc chung

## Branch

| Branch | Dùng cho | Ai đẩy lên |
| --- | --- | --- |
| `main` | Bản ổn định, luôn chạy được. Là thứ mang đi demo | Chỉ qua Pull Request, có ít nhất một người khác duyệt |
| `dev/scanner` | Phần 1: Scanner và AI | Người làm Scanner |
| `dev/mcp-watcher` | Phần 2: MCP gateway và Guard Watcher | Người làm MCP và Bot |
| `dev/guard-console` | Phần 3: Authority Guard và Migration Console | Người làm Authority Guard và Console |
| `feat/<phần>-<việc>` | Một việc nhỏ, tách từ branch `dev/` của mình (tuỳ chọn) | Người làm việc đó |
| `backup/*` | Bản lưu trước khi tái cấu trúc. Không sửa | Không ai |

Luồng làm việc:

1. Làm trên `dev/<phần>` của mình (hoặc `feat/...` tách từ đó).
2. Ít nhất mỗi tuần, hoặc khi xong một mốc trong `tasks.md`, mở Pull Request từ `dev/<phần>` vào `main`.
3. Sau khi `main` có thay đổi của người khác, kéo về branch của mình: `git checkout dev/<phần> && git merge main`.
4. Không sửa thư mục của phần khác trong branch của mình. Cần đổi thì nhắn người phụ trách, hoặc mở PR riêng.

## Commit

Dạng `loại(phần): mô tả ngắn`, ví dụ:

- `feat(scanner): đọc config_authority của Squads v4`
- `fix(watcher): không gửi trùng tin khi khởi động lại`
- `docs(specs): thêm đường nhanh cho Authority Guard`
- `test(guard): AC3 lockdown chặn đề xuất cũ`

Loại: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`. Phần: `scanner`, `mcp`, `watcher`, `guard`, `console`, `specs`, `repo`.

## Pull Request vào `main`

Điền mẫu `.github/pull_request_template.md`. Người duyệt kiểm tra tối thiểu:

- Test đã chạy và kết quả ghi trong PR.
- Không có `.env`, key, token, dữ liệu lớn trong diff.
- Số credit Helius đã dùng.
- Nếu đổi định dạng dữ liệu trao đổi giữa các phần: đã cập nhật `docs/data-contract.md` và người phụ trách phần dùng dữ liệu đó đã đồng ý.
- Nếu đổi hành vi: đã cập nhật `specs/`.

## Ai phụ trách phần nào

| Phần | Thư mục | Spec |
| --- | --- | --- |
| Scanner và AI | `scanner/` | (chưa có; danh sách việc cần sửa nằm trong tài liệu "Phần 1: danh sách việc cần sửa") |
| MCP gateway | `mcp/` | (chưa có) |
| Guard Watcher | `watcher/` | `specs/guard-watcher/` |
| Authority Guard | `programs/authority-guard/` | `specs/authority-guard/` |
| Migration Console | `web/console/` | `specs/migration-console/` |

## Máy và bí mật

- Mỗi người tự tạo `local/secrets/.env` từ `.env.example`.
- Helius key dùng chung một hạn mức 1 triệu credit/tháng. Trước khi chạy việc tốn trên 10.000 credit, báo cả đội.
