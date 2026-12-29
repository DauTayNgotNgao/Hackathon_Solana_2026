import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Shell } from "./providers";

export const metadata: Metadata = {
  title: "Migration Console · Quantum Exposure",
  description: "Tra rủi ro lượng tử của program Solana và đưa quyền nâng cấp vào Authority Guard.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
