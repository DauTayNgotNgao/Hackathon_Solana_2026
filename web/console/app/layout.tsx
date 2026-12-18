import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Migration Console · Quantum Exposure",
  description: "Tra rủi ro lượng tử của program Solana và đưa quyền nâng cấp vào Authority Guard.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>
        <header className="top">
          <span className="brand">Migration Console</span>
          <span className="pill">devnet · chưa audit</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
