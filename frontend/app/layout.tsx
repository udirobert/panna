import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Panna — Match Intelligence That Explains Itself",
  description: "Football analysis, commentary and replays linked to the match events behind each claim.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
