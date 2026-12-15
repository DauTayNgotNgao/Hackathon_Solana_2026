# Specs

Mỗi phần có một thư mục, gồm ba file theo kiểu spec-driven development:

- `spec.md`: làm gì, vì sao, tiêu chí chấp nhận (mỗi tiêu chí là một test).
- `plan.md`: thiết kế kỹ thuật.
- `tasks.md`: các bước làm, tick dần.

Đổi hành vi thì sửa spec trước, rồi mới sửa code. Tiêu chí chấp nhận đánh số `AC<N>`; tên test nên chứa số đó.

| Thư mục | Phần |
| --- | --- |
| `authority-guard/` | Program giữ quyền, time lock, guardian Falcon, đường nhanh |
| `migration-console/` | Web tra rủi ro và chuyển quyền vào Guard |
| `guard-watcher/` | Bot theo dõi Guard và báo động |
| [scanner/](scanner/spec.md) | Báo cáo Risk và tra cứu snapshot qua CLI, MCP, x402 · [Thiết kế](scanner/plan.md) · [Kiểm thử](scanner/tasks.md) |
| `mcp/` | (chưa có) |
