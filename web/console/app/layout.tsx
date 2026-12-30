import type { Metadata } from "next";
import { Inter, Saira } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { Shell } from "./providers";

const body = Inter({ subsets: ["latin"], variable: "--font-body" });
const display = Saira({ subsets: ["latin"], weight: ["700", "800"], variable: "--font-display" });

export const metadata: Metadata = {
  title: "Migration Console · Quantum Exposure",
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
