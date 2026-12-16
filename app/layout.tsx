import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { JetBrains_Mono, Silkscreen, Space_Grotesk } from "next/font/google";
import { APP_BASE_PATH, SITE_META } from "@/lib/constants";
import "./globals.css";

const nukuNuku = localFont({
  src: "../public/fonts/nuku1.ttf",
  variable: "--font-nuku-nuku",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ui-sans",
  display: "swap",
});

const silkscreen = Silkscreen({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-pixel",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: SITE_META.title,
  description: SITE_META.description,
  icons: {
    icon: [
      { url: `${APP_BASE_PATH}/pixel-journal/tabibito-head-logo.svg`, type: "image/svg+xml" },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: "#1e1610",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${spaceGrotesk.variable} ${silkscreen.variable} ${mono.variable} ${nukuNuku.variable}`}
      >
        {children}
      </body>
    </html>
  );
}
