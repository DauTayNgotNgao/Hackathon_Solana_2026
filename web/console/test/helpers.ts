import { getAddressEncoder, getBase64Decoder, type Address, type RpcTransport } from "@solana/kit";
import { CreditMeter, MemoryStore, createCountedRpc } from "@/lib/rpc";

export type FakeAccount = { owner: string; executable?: boolean; data: Uint8Array; lamports?: bigint };

/** Transport giả: trả lời getMultipleAccounts từ một bảng account, ghi lại mọi payload. */
export function fakeChain(accounts: Record<string, FakeAccount>) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const transport = (async ({ payload }: { payload: unknown }) => {
    const { method, params, id } = payload as { method: string; params: unknown[]; id: number };
    calls.push({ method, params });
    if (method !== "getMultipleAccounts") throw new Error(`fakeChain không hỗ trợ ${method}`);
    const [addresses, config] = params as [string[], { dataSlice?: { offset: number; length: number } }];
    const value = addresses.map((a) => {
      const acc = accounts[a];
      if (!acc) return null;
      const slice = config?.dataSlice;
      const data = slice ? acc.data.subarray(slice.offset, slice.offset + slice.length) : acc.data;
      return {
        owner: acc.owner,
        executable: acc.executable ?? false,
        lamports: Number(acc.lamports ?? 1_000_000n),
        rentEpoch: 0,
        space: acc.data.length,
        data: [getBase64Decoder().decode(data), "base64"],
      };
    });
    return { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value } };
  }) as unknown as RpcTransport;
  return { transport, calls };
}

export function testRpc(accounts: Record<string, FakeAccount>, budget = 100) {
  const store = new MemoryStore();
  const meter = new CreditMeter({ name: "test", budget, store, now: () => new Date("2026-12-18T12:00:00Z") });
  const chain = fakeChain(accounts);
  const rpc = createCountedRpc("http://fake.invalid", meter, chain.transport);
  return { rpc, meter, calls: chain.calls };
}

export function addressBytes(address: string): Uint8Array {
  return new Uint8Array(getAddressEncoder().encode(address as Address));
}

/** Account program loader v3 + ProgramData (slot, authority, ELF giả). */
export function upgradeable(program: string, programdata: string, authority: string | null, slot = 123n) {
  const p = new Uint8Array(36);
  new DataView(p.buffer).setUint32(0, 2, true);
  p.set(addressBytes(programdata), 4);
  const d = new Uint8Array(45 + 16);
  const view = new DataView(d.buffer);
  view.setUint32(0, 3, true);
  view.setBigUint64(4, slot, true);
  if (authority) {
    d[12] = 1;
    d.set(addressBytes(authority), 13);
  }
  const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
  return {
    [program]: { owner: loader, executable: true, data: p },
    [programdata]: { owner: loader, data: d },
  } satisfies Record<string, FakeAccount>;
}

/** Mint: 82 byte; với Token-2022 thêm phần đệm tới 165, byte loại account và TLV PermanentDelegate. */
export function mint(opts: {
  mintAuthority: string | null;
  freeze: string | null;
  delegate?: string;
  token2022?: boolean;
  /** Extension thêm vào sau PermanentDelegate: loại và dữ liệu thô. */
  extensions?: Array<{ type: number; data: Uint8Array }>;
}) {
  const base = new Uint8Array(82);
  const view = new DataView(base.buffer);
  if (opts.mintAuthority) {
    view.setUint32(0, 1, true);
    base.set(addressBytes(opts.mintAuthority), 4);
  }
  view.setBigUint64(36, 1_000_000n, true);
  base[44] = 6;
  base[45] = 1;
  if (opts.freeze) {
    view.setUint32(46, 1, true);
    base.set(addressBytes(opts.freeze), 50);
  }
  if (!opts.token2022) return base;
  const tlv: Array<{ type: number; data: Uint8Array }> = [];
  if (opts.delegate) tlv.push({ type: 12, data: addressBytes(opts.delegate) });
  tlv.push(...(opts.extensions ?? []));
  const out = new Uint8Array(166 + tlv.reduce((n, e) => n + 4 + e.data.length, 0));
  out.set(base, 0);
  out[165] = 1;
  const v = new DataView(out.buffer);
  let at = 166;
  for (const e of tlv) {
    v.setUint16(at, e.type, true);
    v.setUint16(at + 2, e.data.length, true);
    out.set(e.data, at + 4);
    at += 4 + e.data.length;
  }
  return out;
}
