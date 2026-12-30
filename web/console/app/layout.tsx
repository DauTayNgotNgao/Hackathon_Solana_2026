import type { Metadata } from "next";
import { Inter, Saira } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { Shell } from "./providers";

const body = Inter({ subsets: ["latin"], variable: "--font-body" });
const display = Saira({ subsets: ["latin"], axes: ["wdth"], variable: "--font-display" });

/** Địa chỉ công khai của web, để X và Discord tìm được ảnh xem trước. Đổi tên miền thì đặt NEXT_PUBLIC_SITE_URL lúc build. */
const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://shorline.netlify.app";
const card = {
  title: "Shorline: lose a key, keep your program",
  description: "Post-quantum guardians for Solana upgrade and mint authorities. Live on devnet, not audited.",
  images: [{ url: "/share.jpg", width: 1200, height: 630, alt: "Shorline: a white and red falcon diving beside the words Lose a key. Keep your program." }],
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  openGraph: { ...card, type: "website", siteName: "Shorline" },
  twitter: { ...card, card: "summary_large_image" },
  title: "Shorline Console",
  description: "Look up who controls a Solana program and move its authorities into an Authority Guard.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${display.variable}`}>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
