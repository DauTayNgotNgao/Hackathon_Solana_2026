import { describe, expect, it } from "vitest";
import * as multisig from "@sqds/multisig-kit";
import { createNoopSigner, generateKeyPairSigner, getAddressEncoder, type Address } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS } from "@quantum-exposure/authority-guard-client";
import { buildAdoptProgram } from "@/lib/guard";
import { SQUADS_PROGRAM, buildSquadsProposal, checkSquads } from "@/lib/squads";
import { testRpc } from "./helpers";

const PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as Address;
const GUARD = "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG" as Address;
const MS = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ" as Address;

async function setup(members: Array<{ key: Address; mask: number }>, txIndex = 4n) {
  const data = new Uint8Array(
    multisig.accounts.getMultisigEncoder().encode({
      createKey: MS,
      configAuthority: "11111111111111111111111111111111" as Address,
      threshold: 2,
      timeLock: 0,
      transactionIndex: txIndex,
      staleTransactionIndex: 0n,
      rentCollector: null,
      bump: 255,
      members: members.map((m) => ({ key: m.key, permissions: { mask: m.mask } })),
    }),
  );
  const [vault0] = await multisig.getVaultPda({ multisigPda: MS, index: 0 });
  const [vault1] = await multisig.getVaultPda({ multisigPda: MS, index: 1 });
  return { ...testRpc({ [MS]: { owner: SQUADS_PROGRAM, data } }), vault0, vault1 };
}

describe("C8: quyền nằm trong vault Squads", () => {
  it("member có Initiate + Vote, authority là vault 1", async () => {
    const wallet = (await generateKeyPairSigner()).address;
    const { rpc, vault1 } = await setup([{ key: wallet, mask: 7 }]);
    const r = await checkSquads(rpc, MS, vault1, wallet);
    expect(r).toMatchObject({ ok: true, vault: vault1, vaultIndex: 1, canVote: true });
  });

  it("authority không phải vault của multisig này", async () => {
    const wallet = (await generateKeyPairSigner()).address;
    const { rpc } = await setup([{ key: wallet, mask: 7 }]);
    const r = await checkSquads(rpc, MS, PROGRAM, wallet);
    expect(r.ok).toBe(false);
  });

  it("ví không phải member, hoặc thiếu quyền Initiate", async () => {
    const wallet = (await generateKeyPairSigner()).address;
    const other = (await generateKeyPairSigner()).address;
    const { rpc, vault0 } = await setup([{ key: other, mask: 7 }, { key: wallet, mask: multisig.Permission.Vote }]);
    expect(await checkSquads(rpc, MS, vault0, other)).toMatchObject({ ok: true });
    const r = await checkSquads(rpc, MS, vault0, wallet);
    expect(r).toEqual({ ok: false, reason: "The connected wallet can’t create proposals (Initiate)." });
    const stranger = (await generateKeyPairSigner()).address;
    expect((await checkSquads(rpc, MS, vault0, stranger)).ok).toBe(false);
  });

  it("địa chỉ không phải multisig Squads", async () => {
    const wallet = (await generateKeyPairSigner()).address;
    const { rpc, vault0 } = await setup([{ key: wallet, mask: 7 }]);
    expect((await checkSquads(rpc, GUARD, vault0, wallet)).ok).toBe(false);
  });

  it("đề xuất: tạo vault transaction chạy adopt_program, tạo proposal, tự duyệt nếu có Vote", async () => {
    const member = await generateKeyPairSigner();
    const { rpc, vault0 } = await setup([{ key: member.address, mask: 7 }], 4n);
    const check = await checkSquads(rpc, MS, vault0, member.address);
    if (!check.ok) throw new Error(check.reason);
    const adopt = await buildAdoptProgram(GUARD, PROGRAM, createNoopSigner(vault0));
    const { transactionIndex, instructions } = await buildSquadsProposal({
      multisig: check.multisig,
      vault: vault0,
      vaultIndex: 0,
      member: member as never,
      canVote: check.canVote,
      inner: [adopt],
    });
    expect(transactionIndex).toBe(5n);
    expect(instructions).toHaveLength(3);
    expect(instructions.every((ix) => ix.programAddress === SQUADS_PROGRAM)).toBe(true);
    // Thông điệp bên trong chứa program Guard và program đích.
    const data = instructions[0].data!;
    const contains = (address: Address) => {
      const bytes = getAddressEncoder().encode(address);
      return data.some((_, i) => bytes.every((b, j) => data[i + j] === b));
    };
    expect(contains(AUTHORITY_GUARD_PROGRAM_ADDRESS)).toBe(true);
    expect(contains(PROGRAM)).toBe(true);
    expect(contains(vault0)).toBe(true);

    const noVote = await buildSquadsProposal({ multisig: check.multisig, vault: vault0, vaultIndex: 0, member: member as never, canVote: false, inner: [adopt] });
    expect(noVote.instructions).toHaveLength(2);
  });
});
