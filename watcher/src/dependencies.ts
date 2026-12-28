// Program mà guardian dựa vào nhưng nhóm không kiểm soát (specs/authority-guard/security-review.md G9).
import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { loaderV3 } from "./decode.js";
import type { Contact } from "./alerts.js";
import type { Dependency } from "./monitor.js";

/** Vector 2.0 và verifier Falcon-512 của Blueshift: cùng địa chỉ trên devnet và mainnet. */
export const DEFAULT_DEPENDENCIES = [
  { name: "Vector 2.0 (Blueshift)", program: "vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny" as Address },
  { name: "Verifier Falcon-512 (Blueshift)", program: "Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb" as Address },
] as const;

/** ProgramData của program loader v3: PDA [program] của loader. */
export async function programDataAddress(program: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress: loaderV3, seeds: [getAddressEncoder().encode(program)] });
  return pda;
}

/**
 * Vector và verifier Falcon, cùng chính program Authority Guard nếu có `guardProgram`: Guard bị nâng cấp thì quyền
 * của mọi dự án dùng Guard gặp nguy (G3).
 */
export async function defaultDependencies(contacts: readonly Contact[], guardProgram?: Address): Promise<Dependency[]> {
  const unique = [...new Map(contacts.map((c) => [`${c.channel}:${c.destination}`, c])).values()];
  const list = [...DEFAULT_DEPENDENCIES, ...guardProgram ? [{ name: "Authority Guard", program: guardProgram }] : []];
  return Promise.all(list.map(async ({ name, program }) =>
    ({ name, program, programData: await programDataAddress(program), contacts: unique })));
}
