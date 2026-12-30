"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { WalletBar, WalletProvider } from "./wallet";

const PAGES = [
  ["/", "Tra cứu"],
  ["/guard/new", "Tạo Guard"],
  ["/protect", "Chuyển quyền"],
  ["/recover", "Phục hồi"],
  ["/drill", "Diễn tập"],
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname().replace(/\/$/, "") || "/";
  return (
    <WalletProvider>
      <header className="top">
        <Link href="/" className="brand">
          Migration Console
        </Link>
        <nav aria-label="Trang">
          {/* Link giữ kết nối ví khi chuyển trang; thẻ a thường tải lại trang và làm mất ví. */}
          {PAGES.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <span className="spacer" />
        <span className="pill">devnet, chưa audit</span>
        <WalletBar />
      </header>
      <main>{children}</main>
    </WalletProvider>
  );
}
