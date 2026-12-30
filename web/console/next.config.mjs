import { fileURLToPath } from "node:url";

/** Trang tĩnh: không có máy chủ, nên không có chỗ giấu API key (web/console/CLAUDE.md). */
const config = {
  output: "export",
  images: { unoptimized: true },
  reactStrictMode: true,
  allowedDevOrigins: ["*.*.ts.net"], // xem bản dev từ máy khác qua `tailscale serve`; không ảnh hưởng bản build
  trailingSlash: true, // /guard/new/ -> out/guard/new/index.html, khớp link trong menu
  // Client của Guard nằm ở programs/authority-guard/client (liên kết qua file:), ngoài thư mục này.
  transpilePackages: ["@quantum-exposure/authority-guard-client"],
  turbopack: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    // Dùng chung một bản @solana/kit với Console, không lấy bản trong node_modules của client.
    resolveAlias: {
      "@solana/kit": "./web/console/node_modules/@solana/kit",
      "@solana/program-client-core": "./web/console/node_modules/@solana/program-client-core",
    },
  },
};
export default config;
