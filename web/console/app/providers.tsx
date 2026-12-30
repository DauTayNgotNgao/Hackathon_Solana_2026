"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { WalletBar, WalletProvider } from "./wallet";

const PAGES = [
  ["/lookup", "Tra cứu"],
  ["/guard/new", "Tạo Guard"],
  ["/protect", "Chuyển quyền"],
  ["/recover", "Phục hồi"],
  ["/drill", "Diễn tập"],
] as const;

const SECTIONS = [
  ["#van-de", "Vấn đề"],
  ["#ban-ghi", "Bản ghi"],
  ["#cach-hoat-dong", "Cách hoạt động"],
  ["#chi-phi", "Chi phí"],
  ["#cong-cu", "Công cụ"],
] as const;

/** Trang giới thiệu có menu riêng; ví chỉ xuất hiện trong Console. */
function LandingHeader() {
  return (
    <header className="top">
      <Link href="/" className="brand">
        Authority Guard
      </Link>
      <nav aria-label="Các phần của trang">
        {SECTIONS.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
      </nav>
      <span className="spacer" />
      <Link className="button" href="/lookup">
        Mở Console
      </Link>
    </header>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname().replace(/\/$/, "") || "/";
  return (
    <WalletProvider>
      {path === "/" ? (
        <LandingHeader />
      ) : (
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
      )}
      <main>{children}</main>
    </WalletProvider>
  );
}
