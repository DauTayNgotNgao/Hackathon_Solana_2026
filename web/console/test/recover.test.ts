import { describe, expect, it } from "vitest";
import { createNoopSigner, getAddressDecoder, some, type Address } from "@solana/kit";
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  MODE_LOCKDOWN,
  MODE_NORMAL,
  PROPOSAL_SIZE,
  findProposalPda,
  getProposalEncoder,
  parseProposeInstruction,
  type Guard,
} from "@quantum-exposure/authority-guard-client";
import { DEMO_VECTOR_ADDRESS } from "@/lib/drill-key";
import { buildUnlockProposal, hasApproved, isRecovered, loadUnlockProposals, validateNewOperator } from "@/lib/recover";
import { testRpc, type FakeAccount } from "./helpers";

const addr = (n: number) => getAddressDecoder().decode(new Uint8Array(32).fill(n)) as Address;
const GUARD = addr(1);
const OPERATOR = addr(2);
const G0 = addr(3);
const G1 = addr(4);
const NEW = addr(5);
const ZERO = "11111111111111111111111111111111" as Address;

const guard = (over: Partial<Guard> = {}) =>
  ({
    operator: OPERATOR,
    guardians: [G0, G1, ZERO, ZERO, ZERO],
    guardianCount: 2,
    guardianThreshold: 2,
    guardianDelay: 0n, fastTrackThreshold: 0,
    mode: MODE_LOCKDOWN,
    modeEpoch: 1,
    proposalCount: 0n,
    ...over,
  }) as unknown as Guard;

type Kind = { newOperator: Address } | "Noop";
async function proposalAccount(index: bigint, kind: Kind, over: Record<string, unknown> = {}): Promise<Record<string, FakeAccount>> {
  const body = getProposalEncoder().encode({
    guard: GUARD,
    index,
    proposer: G0,
    byGuardian: true,
    modeEpoch: 1,
    createdAt: 100n,
    eta: 100n,
    approvals: 0b01,
    status: 0,
    fastTrack: false,
    executedAt: 0n,
    bump: 255,
    action: kind === "Noop" ? { __kind: "Noop" } : { __kind: "Unlock", newOperator: some(kind.newOperator) },
    ...over,
  } as never);
  const data = new Uint8Array(PROPOSAL_SIZE); // như trên chain: phần thừa sau action là số 0
  data.set(body);
  return { [await findProposalPda(GUARD, index)]: { owner: AUTHORITY_GUARD_PROGRAM_ADDRESS, data } };
}

describe("AC9: operator mới khi Unlock", () => {
  it("nhận một địa chỉ mới", () => {
    expect(validateNewOperator(guard(), ` ${NEW} `)).toEqual({ ok: true, operator: NEW });
  });

  it.each([
    ["rỗng", ""],
    ["không phải địa chỉ", "abc"],
    ["địa chỉ mặc định", ZERO],
    ["operator hiện tại", OPERATOR],
    ["một guardian", G1],
    ["khoá demo công khai", DEMO_VECTOR_ADDRESS],
  ])("từ chối %s", (_, value) => {
    expect(validateNewOperator(guard(), value).ok).toBe(false);
  });

  it("đề xuất Unlock mang đúng operator mới; payer tách khỏi proposer", async () => {
    const ix = await buildUnlockProposal(GUARD, 7n, createNoopSigner(G0), createNoopSigner(NEW), NEW);
    const parsed = parseProposeInstruction(ix as never);
    expect(parsed.data.action).toEqual({ __kind: "Unlock", newOperator: some(NEW) });
    expect(parsed.accounts.proposal.address).toBe(await findProposalPda(GUARD, 7n));
    expect(parsed.accounts.proposer.address).toBe(G0);
    expect(parsed.accounts.payer.address).toBe(NEW);
  });
});

describe("AC9: danh sách đề xuất Unlock", () => {
  it("chỉ giữ Unlock còn hiệu lực, mới nhất trước, một lời gọi RPC", async () => {
    const accounts = {
      ...(await proposalAccount(0n, { newOperator: NEW }, { modeEpoch: 0 })), // epoch cũ
      ...(await proposalAccount(1n, "Noop")),
      ...(await proposalAccount(2n, { newOperator: NEW }, { status: 2 })), // đã huỷ
      ...(await proposalAccount(3n, { newOperator: NEW })),
      ...(await proposalAccount(4n, { newOperator: addr(9) }, { approvals: 0b11 })),
    };
    const { rpc, calls } = testRpc(accounts);
    const list = await loadUnlockProposals(rpc, GUARD, guard({ proposalCount: 5n }), 200n);
    expect(list.map((p) => [p.index, p.newOperator, p.approvals, p.state])).toEqual([
      [4n, addr(9), 2, "ready"],
      [3n, NEW, 1, "waiting"],
    ]);
    expect(calls).toHaveLength(1);
  });

  it("đủ phiếu nhưng chưa tới eta thì chưa thực thi được", async () => {
    const { rpc } = testRpc(await proposalAccount(0n, { newOperator: NEW }, { approvals: 0b11, eta: 500n }));
    const [p] = await loadUnlockProposals(rpc, GUARD, guard({ proposalCount: 1n }), 499n);
    expect(p.state).toBe("waiting");
  });

  it("bỏ qua account không thuộc program Guard", async () => {
    const accounts = await proposalAccount(0n, { newOperator: NEW });
    for (const a of Object.values(accounts)) a.owner = ZERO;
    const { rpc } = testRpc(accounts);
    expect(await loadUnlockProposals(rpc, GUARD, guard({ proposalCount: 1n }), 200n)).toEqual([]);
  });

  it("Guard ở Normal thì không đọc gì", async () => {
    const { rpc, calls } = testRpc({});
    expect(await loadUnlockProposals(rpc, GUARD, guard({ mode: MODE_NORMAL, proposalCount: 3n }), 200n)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

it("biết guardian nào đã duyệt, và khi nào thì coi là đã phục hồi", () => {
  const proposal = { approvals: 0b10 } as never;
  expect(hasApproved(guard(), proposal, G0)).toBe(false);
  expect(hasApproved(guard(), proposal, G1)).toBe(true);
  expect(hasApproved(guard(), proposal, NEW)).toBe(false);
  expect(isRecovered(guard({ mode: MODE_NORMAL, operator: NEW }), NEW)).toBe(true);
  expect(isRecovered(guard({ mode: MODE_NORMAL }), NEW)).toBe(false);
  expect(isRecovered(guard({ operator: NEW }), NEW)).toBe(false);
});
