import type { Metadata } from "next";
import localFont from "next/font/local";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";

// Self-hosted so the build needs no network. Keep the latin file last:
// next/font measures it to size the fallback font.
const geistSans = localFont({
  src: [
    { path: "../../public/fonts/geist-latin-ext.woff2", weight: "100 900" },
    { path: "../../public/fonts/geist-latin.woff2", weight: "100 900" },
  ],
  variable: "--font-geist-sans",
});

const geistMono = localFont({
  src: [
    { path: "../../public/fonts/geist-mono-latin-ext.woff2", weight: "100 900" },
    { path: "../../public/fonts/geist-mono-latin.woff2", weight: "100 900" },
  ],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  title: 'HYPERION',
  description: 'The watch from above.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClerkProvider>
      <html
        lang="en"
        className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      >
        <body className="min-h-full flex flex-col">{children}</body>
      </html>
    </ClerkProvider>
  );
}
