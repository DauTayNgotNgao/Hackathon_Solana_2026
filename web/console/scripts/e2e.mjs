// Build trang tĩnh trỏ RPC hành động vào local validator, rồi chạy Playwright (C10).
//   E2E_RPC=http://127.0.0.1:8899 npm run e2e
import { spawnSync } from "node:child_process";

const rpc = process.env.E2E_RPC || "http://127.0.0.1:8899";
const env = { ...process.env, E2E_RPC: rpc, NEXT_PUBLIC_ACTION_RPC: rpc, NEXT_PUBLIC_CLUSTER: "devnet" };
const run = (cmd, args) => {
  // Trên Windows, npx là file .cmd nên phải chạy qua shell; các tham số ở đây cố định.
  const r =
    process.platform === "win32"
      ? spawnSync([cmd, ...args].join(" "), { stdio: "inherit", env, shell: true })
      : spawnSync(cmd, args, { stdio: "inherit", env });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run("npx", ["next", "build"]);
run("npx", ["playwright", "test", ...process.argv.slice(2)]);
