"use client";

import type { ReactNode } from "react";
import { WalletBar, WalletProvider } from "./wallet";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <WalletProvider>
      <header className="top">
        <span className="brand">Migration Console</span>
        <nav>
          <a href="/">Tra cứu</a>
          <a href="/guard/new/">Tạo Guard</a>
          <a href="/protect/">Chuyển quyền</a>
          <a href="/recover/">Phục hồi</a>
          <a href="/drill/">Diễn tập</a>
        </nav>
        <span className="pill">devnet · chưa audit</span>
        <span className="spacer" />
        <WalletBar />
      </header>
      <main>{children}</main>
    </WalletProvider>
  );
}
