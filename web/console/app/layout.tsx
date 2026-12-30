import type { Metadata } from "next";
import { Inter, Montserrat } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { Shell } from "./providers";

const body = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-body" });
const display = Montserrat({ subsets: ["latin", "vietnamese"], weight: ["700", "800"], variable: "--font-display" });

export const metadata: Metadata = {
  title: "Migration Console · Quantum Exposure",
  description: "Tra rủi ro lượng tử của program Solana và đưa quyền nâng cấp vào Authority Guard.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" className={`${body.variable} ${display.variable}`}>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
