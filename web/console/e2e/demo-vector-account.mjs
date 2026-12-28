// Ghi tài khoản Vector của khoá Falcon demo (như sau Initialize) ra JSON cho `solana-test-validator --account`.
// Chỉ dùng cho local validator trong E2E; trên devnet tài khoản này phải được tạo thật bằng giao dịch V1.
//   node e2e/demo-vector-account.mjs <file.json>
import { readFileSync, writeFileSync } from "node:fs";
import { getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { sha256 } from "@noble/hashes/sha2.js";

const VECTOR = "vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny";
const FALCON = "Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb";
const src = readFileSync(new URL("../lib/drill-key.ts", import.meta.url), "utf8");
const pick = (name) => src.match(new RegExp(`${name} =\\s*([^;]+);`))[1].replace(/["+\s]/g, "");
const identity = Uint8Array.from(Buffer.from(pick("DEMO_IDENTITY_HEX"), "hex"));
const enc = getAddressEncoder();
const seed = sha256(new Uint8Array([...enc.encode(FALCON), ...identity]));
const [vector, bump] = await getProgramDerivedAddress({ programAddress: VECTOR, seeds: ["vector", seed] });
if (vector !== pick("DEMO_VECTOR_ADDRESS")) throw new Error(`địa chỉ Vector không khớp: ${vector}`);
const [, systemBump] = await getProgramDerivedAddress({ programAddress: VECTOR, seeds: [enc.encode(vector)] });
const data = new Uint8Array(112 + identity.length);
data.fill(7, 0, 32);
data.set(seed, 32);
data.set(enc.encode(FALCON), 64);
data[104] = bump;
data[105] = systemBump;
new DataView(data.buffer).setUint16(106, identity.length, true);
data.set(identity, 112);
writeFileSync(
  process.argv[2],
  JSON.stringify({
    pubkey: vector,
    account: { lamports: 100_000_000, data: [Buffer.from(data).toString("base64"), "base64"], owner: VECTOR, executable: false, rentEpoch: 0, space: data.length },
  }),
);
console.log(`đã ghi ${vector} (${data.length} byte)`);
