// Chép program_risk.json của Scanner (LOCAL_DIR/data, mặc định ./local ở gốc repo) vào public/data để trang tĩnh đọc.
// Không có file thì bỏ qua: trang tra cứu vẫn chạy, chỉ đọc trực tiếp từ RPC.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const localDir = resolve(repoRoot, process.env.LOCAL_DIR || "local");
const source = resolve(localDir, "data", "program_risk.json");
const target = fileURLToPath(new URL("../public/data/program_risk.json", import.meta.url));

if (!existsSync(source)) {
  console.warn(`Không thấy ${source}: Console chỉ đọc authority trực tiếp từ RPC.`);
} else {
  mkdirSync(fileURLToPath(new URL("../public/data/", import.meta.url)), { recursive: true });
  copyFileSync(source, target);
  console.log(`Đã chép ${source} -> ${target}`);
}
