import { createHash } from "node:crypto";

// Input is the complete payload returned by the decoder, without the loader header.
export function executableHash(payload: Uint8Array): string {
  let end = payload.length;
  while (end > 0 && payload[end - 1] === 0) end--;
  if (end === 0) throw new Error("Missing executable payload");
  return createHash("sha256").update(payload.subarray(0, end)).digest("hex");
}
