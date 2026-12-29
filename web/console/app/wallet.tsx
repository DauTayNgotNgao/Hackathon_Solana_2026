"use client";

/**
 * Kết nối ví qua Wallet Standard (C4). Chỉ lấy địa chỉ và signer của ví; không nhận khoá riêng.
 */
import { useWalletAccountTransactionSendingSigner } from "@solana/react";
import { useConnect, useDisconnect, useWallets, type UiWallet, type UiWalletAccount } from "@wallet-standard/react";
import { getWalletAccountFeature } from "@wallet-standard/ui-features";
import { walletSupportsV1 } from "@/lib/send";
import type { Address, TransactionSendingSigner } from "@solana/kit";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export const CHAIN = `solana:${process.env.NEXT_PUBLIC_CLUSTER || "devnet"}` as const;

type WalletState = {
  account: UiWalletAccount | null;
  setAccount: (account: UiWalletAccount | null) => void;
};

const WalletContext = createContext<WalletState>({ account: null, setAccount: () => {} });

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<UiWalletAccount | null>(null);
  const value = useMemo(() => ({ account, setAccount }), [account]);
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWalletAccount(): UiWalletAccount | null {
  return useContext(WalletContext).account;
}

/** Ví đang kết nối có gửi được giao dịch v1 (SIMD-0385) không. */
export function useWalletSupportsV1(): boolean {
  const account = useContext(WalletContext).account;
  if (!account || !account.features.includes("solana:signAndSendTransaction")) return false;
  try {
    return walletSupportsV1(getWalletAccountFeature(account, "solana:signAndSendTransaction"));
  } catch {
    return false;
  }
}

export function useWalletAddress(): Address | null {
  return (useContext(WalletContext).account?.address as Address | undefined) ?? null;
}

function WalletButton({ wallet }: { wallet: UiWallet }) {
  const { setAccount } = useContext(WalletContext);
  const [connecting, connect] = useConnect(wallet);
  return (
    <button
      type="button"
      disabled={connecting}
      onClick={async () => {
        const accounts = await connect();
        setAccount(accounts.find((a) => a.chains.includes(CHAIN)) ?? accounts[0] ?? null);
      }}
    >
      {connecting ? "Đang kết nối…" : wallet.name}
    </button>
  );
}

function Disconnect({ wallet }: { wallet: UiWallet }) {
  const { setAccount } = useContext(WalletContext);
  const [, disconnect] = useDisconnect(wallet);
  return (
    <button type="button" className="link" onClick={() => disconnect().finally(() => setAccount(null))}>
      Ngắt kết nối
    </button>
  );
}

export function WalletBar() {
  const wallets = useWallets().filter((w) => w.chains.some((c) => c.startsWith("solana:")));
  const { account } = useContext(WalletContext);
  if (account) {
    const owner = wallets.find((w) => w.accounts.some((a) => a.address === account.address));
    return (
      <span className="wallet">
        <code>{account.address.slice(0, 4)}…{account.address.slice(-4)}</code>
        {owner && <Disconnect wallet={owner} />}
      </span>
    );
  }
  if (wallets.length === 0) return <span className="meta">Chưa thấy ví Solana nào (Phantom, Solflare, Backpack…)</span>;
  return (
    <span className="wallet">
      {wallets.map((w) => (
        <WalletButton key={w.name} wallet={w} />
      ))}
    </span>
  );
}

/** Lấy signer của ví đang kết nối cho `CHAIN`; component con chỉ được render khi đã có account. */
export function WithSigner({ account, children }: { account: UiWalletAccount; children: (signer: TransactionSendingSigner) => ReactNode }) {
  const signer = useWalletAccountTransactionSendingSigner(account, CHAIN);
  return <>{children(signer)}</>;
}
