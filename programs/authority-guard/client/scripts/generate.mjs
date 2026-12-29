// Sinh client @solana/kit từ IDL Anchor vào src/generated. Chạy lại sau mỗi lần `anchor build` đổi IDL:
//   cp target/idl/authority_guard.json programs/authority-guard/idl/ && npm run generate
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createFromRoot } from "codama";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";

const idlPath = fileURLToPath(new URL("../../idl/authority_guard.json", import.meta.url));
const out = fileURLToPath(new URL("..", import.meta.url)); // gói client; code nằm ở src/generated
const idl = JSON.parse(readFileSync(idlPath, "utf8"));
const codama = createFromRoot(rootNodeFromAnchor(idl));
await codama.accept(renderVisitor(out, { deleteFolderBeforeRendering: true, formatCode: true }));
console.log(`Đã sinh client vào ${out}src/generated`);
