/**
 * Tài khoản Vector 2.0 của guardian Falcon-512 (plan mục 4d, C11).
 *
 * Console chỉ nhận phần CÔNG KHAI của guardian: file `<tên>.pub.json` do `falcon-keygen` in ra. Không có hàm nào ở đây
 * nhận, đọc hay lưu khoá riêng (web/console/CLAUDE.md).
 */
import { verifierKey, vector } from "@blueshift-gg/vector";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { AccountRole, address, type Address, type Instruction } from "@solana/kit";
import type { CountedRpc } from "./rpc";

export const VECTOR_PROGRAM = address("vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny");
export const FALCON_VERIFIER = address("Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb");
/** Identity Falcon-512 đã "prepare" như verifier đọc. */
export const FALCON_IDENTITY_LEN = 1024;
const FALCON_SIGNATURE_LEN = 666;

/** Tên trường mà file công khai không bao giờ được có: thấy là từ chối, để không lỡ dán nhầm file khoá riêng. */
/** Tên trường gợi ý khoá riêng: so theo chuỗi con, không phân biệt hoa thường, kể cả trong object con (G8). */
const SECRET_HINT = /secret|private|seed|mnemonic|keypair|passphrase/i;

/** Tìm trường có tên giống khoá riêng ở mọi cấp của object. Trả về đường dẫn, ví dụ "keys.secret_key_hex". */
export function findSecretField(value: unknown, path = ""): string | null {
  if (typeof value !== "object" || value === null) return null;
  for (const [key, child] of Object.entries(value)) {
    const here = path ? `${path}.${key}` : key;
    if (SECRET_HINT.test(key) || key.toLowerCase() === "sk") return here;
    const nested = findSecretField(child, here);
    if (nested) return nested;
  }
  return null;
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error("Invalid hex string.");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Khoá Vector của một guardian Falcon-512: chữ ký nén, đệm tới 666 byte. */
export function falconVectorKey(identity: Uint8Array) {
  if (identity.length !== FALCON_IDENTITY_LEN) throw new Error(`A Falcon-512 identity must be ${FALCON_IDENTITY_LEN} bytes.`);
  return verifierKey({
    verifier: new PublicKey(FALCON_VERIFIER),
    identity,
    signatureLength: FALCON_SIGNATURE_LEN,
    encode: (_update, signature) => {
      if (signature.length <= 41 || signature.length > FALCON_SIGNATURE_LEN || signature[0] !== 0x39) {
        throw new Error("Not a compressed Falcon-512 signature.");
      }
      const padded = new Uint8Array(FALCON_SIGNATURE_LEN);
      padded.set(signature);
      return padded;
    },
  });
}

export function falconVectorAddress(identity: Uint8Array): Address {
  return address(vector(falconVectorKey(identity)).address.toBase58());
}

export type GuardianPub = { name: string; identity: Uint8Array; vectorAddress: Address };

/**
 * Đọc file công khai của guardian. Từ chối khi: không phải JSON, có trường giống khoá riêng, không phải Falcon-512 của
 * verifier `Fa1con512…`, identity sai cỡ, hoặc địa chỉ Vector tính lại không khớp `vector_address`.
 */
export function parseGuardianPub(text: string): GuardianPub {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not JSON.");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("The file is not in pub.json format.");
  const o = data as Record<string, unknown>;
  const leaked = findSecretField(o);
  if (leaked) throw new Error(`The file has a "${leaked}" field, which looks like a private key. Never put a private key into the Console.`);
  if (o.scheme !== "falcon512") throw new Error("Only Falcon-512 guardians are supported (scheme = falcon512).");
  if (o.verifier !== FALCON_VERIFIER) throw new Error("The verifier is not Vector’s Falcon-512 (Fa1con512…).");
  if (typeof o.identity_hex !== "string" || typeof o.vector_address !== "string") {
    throw new Error("identity_hex or vector_address is missing.");
  }
  const identity = hexToBytes(o.identity_hex);
  const computed = falconVectorAddress(identity);
  if (computed !== o.vector_address) {
    throw new Error(`The Vector address does not match: the file says ${o.vector_address}, but the identity gives ${computed}.`);
  }
  return { name: typeof o.name === "string" ? o.name : "guardian", identity, vectorAddress: computed };
}

/** Lệnh web3.js (SDK Vector) sang lệnh của @solana/kit. */
export function fromWeb3(ix: TransactionInstruction): Instruction {
  return {
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map((k) => ({
      address: address(k.pubkey.toBase58()),
      role: k.isSigner
        ? k.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : k.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: new Uint8Array(ix.data),
  };
}

/** Lệnh `Initialize` tạo tài khoản Vector của guardian; `payer` trả phí và tiền thuê, guardian không cần ký. */
export function buildVectorInitialize(identity: Uint8Array, payer: Address): Instruction[] {
  return vector(falconVectorKey(identity)).initialize(new PublicKey(payer)).map(fromWeb3);
}

export type VectorAccountStatus = "missing" | "ready" | "foreign";

/** Các tài khoản Vector đã có trên mạng chưa (1 credit cho tối đa 100 địa chỉ). */
export async function readVectorAccounts(rpc: CountedRpc, addresses: Address[]): Promise<VectorAccountStatus[]> {
  if (addresses.length === 0) return [];
  const { value } = await rpc
    .getMultipleAccounts(addresses, { encoding: "base64", dataSlice: { offset: 0, length: 0 } })
    .send();
  return value.map((a) => (a === null ? "missing" : a.owner === VECTOR_PROGRAM ? "ready" : "foreign"));
}
