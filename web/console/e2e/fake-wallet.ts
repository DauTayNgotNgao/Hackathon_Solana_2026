/**
 * Ví giả theo Wallet Standard, chỉ dùng trong E2E. Khoá Ed25519 do test sinh ra (không phải khoá của ai), truyền vào
 * trang qua addInitScript; ví ký bằng WebCrypto rồi gửi giao dịch tới RPC của local validator.
 * Console vẫn chỉ thấy ví qua Wallet Standard như mọi ví thật.
 */
export function fakeWalletScript(args: { pkcs8: number[]; publicKey: number[]; address: string; rpc: string; chain: string }) {
  return `(${install.toString()})(${JSON.stringify(args)});`;
}

function install(args: { pkcs8: number[]; publicKey: number[]; address: string; rpc: string; chain: string }) {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const b58decode = (s: string) => {
    let n = 0n;
    for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
    const bytes: number[] = [];
    while (n > 0n) {
      bytes.unshift(Number(n % 256n));
      n /= 256n;
    }
    for (const c of s) {
      if (c !== "1") break;
      bytes.unshift(0);
    }
    return new Uint8Array(bytes);
  };
  const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const keyPromise = crypto.subtle.importKey("pkcs8", new Uint8Array(args.pkcs8), { name: "Ed25519" }, false, ["sign"]);

  // Như Phantom: giao dịch v0 chưa có lệnh ComputeBudget thì ví tự thêm hạn mức CU và priority fee trước khi ký.
  function addPriorityFee(wire: Uint8Array): Uint8Array {
    if (wire[0] !== 1 || wire[65] !== 0x80) return wire;
    const budget = b58decode("ComputeBudget111111111111111111111111111111");
    const message = wire.subarray(65);
    const keyCount = message[4];
    const keysEnd = 5 + 32 * keyCount;
    for (let at = 5; at < keysEnd; at += 32) if (b64(message.subarray(at, at + 32)) === b64(budget)) return wire;
    const head = message.slice(0, 5);
    head[3]++; // thêm một khoá chỉ đọc, không ký
    head[4]++;
    const limit = [keyCount, 0, 5, 2, 0xc0, 0x5c, 0x15, 0]; // 1.400.000 CU
    const price = [keyCount, 0, 9, 3, 0xe8, 3, 0, 0, 0, 0, 0, 0];
    return new Uint8Array([...wire.subarray(0, 65), ...head, ...message.subarray(5, keysEnd), ...budget,
      ...message.subarray(keysEnd, keysEnd + 32), message[keysEnd + 32] + 2, ...limit, ...price,
      ...message.subarray(keysEnd + 33)]);
  }

  async function signWire(wire: Uint8Array): Promise<Uint8Array> {
    if (wire[0] === 0x81) return signV1(wire);
    const count = wire[0];
    if (count >= 0x80) throw new Error("ví giả: quá nhiều chữ ký");
    const message = wire.subarray(1 + 64 * count);
    // Ví chỉ ký ở vị trí fee payer (khoá tài khoản đầu tiên của message).
    const keysStart = message[0] & 0x80 ? 4 : 3;
    const firstKey = message.subarray(keysStart + 1, keysStart + 33);
    if (b64(firstKey) !== b64(new Uint8Array(args.publicKey))) throw new Error("ví giả: fee payer không phải ví này");
    const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", await keyPromise, new Uint8Array(message)));
    const signed = new Uint8Array(wire);
    signed.set(signature, 1);
    return signed;
  }

  // Giao dịch v1 (SIMD-0385): version (0x81) | header(3) | config mask(4) | lifetime(32) | số lệnh(1) | số khoá(1) |
  // khoá... | ... | chữ ký ở cuối (số chữ ký = header[0]). Ví ký phần trước các chữ ký, ở vị trí fee payer (khoá đầu).
  async function signV1(wire: Uint8Array): Promise<Uint8Array> {
    const count = wire[1];
    const messageEnd = wire.length - 64 * count;
    const firstKey = wire.subarray(42, 74);
    if (b64(firstKey) !== b64(new Uint8Array(args.publicKey))) throw new Error("ví giả: fee payer v1 không phải ví này");
    const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", await keyPromise, new Uint8Array(wire.subarray(0, messageEnd))));
    const signed = new Uint8Array(wire);
    signed.set(signature, messageEnd);
    return signed;
  }

  const account = {
    address: args.address,
    publicKey: new Uint8Array(args.publicKey),
    chains: [args.chain],
    features: ["solana:signAndSendTransaction", "solana:signTransaction"],
    label: "E2E",
  };
  const wallet = {
    version: "1.0.0",
    name: "E2E Wallet",
    icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiLz4=",
    chains: [args.chain],
    accounts: [account],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0, 1],
        signTransaction: async (...inputs: Array<{ transaction: Uint8Array }>) =>
          Promise.all(inputs.map(async (i) => ({ signedTransaction: await signWire(i.transaction) }))),
      },
      "solana:signAndSendTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0, 1],
        signAndSendTransaction: async (...inputs: Array<{ transaction: Uint8Array }>) =>
          Promise.all(
            inputs.map(async (i) => {
              const signed = await signWire(addPriorityFee(i.transaction));
              const res = await fetch(args.rpc, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "sendTransaction",
                  params: [b64(signed), { encoding: "base64", preflightCommitment: "confirmed" }],
                }),
              }).then((r) => r.json());
              if (res.error) throw new Error(`ví giả: ${res.error.message} ${JSON.stringify(res.error.data?.logs ?? [])}`);
              return { signature: b58decode(res.result) };
            }),
          ),
      },
    },
  };
  const register = (api: { register: (w: unknown) => void }) => api.register(wallet);
  window.addEventListener("wallet-standard:app-ready", (e) => register((e as CustomEvent).detail));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
}
