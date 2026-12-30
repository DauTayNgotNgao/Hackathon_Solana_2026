"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Logo } from "./logo";
import { WalletBar, WalletProvider } from "./wallet";

const PAGES = [
  ["/lookup", "Look up"],
  ["/guard/new", "Create Guard"],
  ["/protect", "Move authority"],
  ["/recover", "Recover"],
  ["/drill", "Drill"],
] as const;

const SECTIONS = [
  ["#problem", "Problem"],
  ["#recording", "Recording"],
  ["#how-it-works", "How it works"],
  ["#cost", "Cost"],
  ["#tools", "Tools"],
] as const;

/** Trang giới thiệu có menu riêng; ví chỉ xuất hiện trong Console. */
function LandingHeader() {
  return (
    <header className="top top-landing">
      <Link href="/" className="brand">
        <Logo />
        Authority Guard
      </Link>
      <nav aria-label="Page sections">
        {SECTIONS.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
      </nav>
      <span className="spacer" />
      <Link className="button" href="/lookup">
        Open Console
      </Link>
    </header>
  );
}

/** Ảnh chim cắt chìm trong nền, dựng từ mô hình ở trang diễn tập. Trang chủ và trang diễn tập đã có hình riêng. */
const BACKDROPS: Record<string, string> = { "/lookup": "head", "/guard/new": "top", "/protect": "fly", "/recover": "perch" };

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname().replace(/\/$/, "") || "/";
  return (
    <WalletProvider>
      {BACKDROPS[path] && <div key={path} className={`backdrop backdrop-${BACKDROPS[path]}`} style={{ backgroundImage: `url(/backdrop/${BACKDROPS[path]}.webp)` }} />}
      {path === "/" ? (
        <LandingHeader />
      ) : (
        <header className="top">
          <Link href="/" className="brand">
            <Logo />
            Migration Console
          </Link>
          <nav aria-label="Pages">
            {/* Link giữ kết nối ví khi chuyển trang; thẻ a thường tải lại trang và làm mất ví. */}
            {PAGES.map(([href, label]) => (
              <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
                {label}
              </Link>
            ))}
          </nav>
          <span className="spacer" />
          <span className="pill">devnet, not audited</span>
          <WalletBar />
        </header>
      )}
      <main>{children}</main>
    </WalletProvider>
  );
}
