
import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { Geist, Geist_Mono } from "next/font/google";

import "@workspace/ui/globals.css";
import { Providers } from "@/components/providers";
import { Toaster } from "@workspace/ui/components/sonner";

const fontSans = Geist({
  subsets: ["latin"],
  variable: "--font-sans",
});

const fontMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://agentbridge-ai-seven.vercel.app"),
  title: {
    default: "AgentBridge AI",
    template: "AgentBridge AI | %s",
  },
  description: "AgentBridge AI helps teams build, deploy, and manage AI-powered customer support agents across conversations and channels.",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "AgentBridge AI",
    title: "AgentBridge AI | AI Customer Support Agents",
    description: "Build, deploy, and manage AI-powered customer support agents across conversations and channels.",
    url: "/",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: "AgentBridge AI customer support platform" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "AgentBridge AI | AI Customer Support Agents",
    description: "Build, deploy, and manage AI-powered customer support agents across conversations and channels.",
    images: ["/opengraph-image"],
  },
  robots: { index: false, follow: false },
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      {
        url: "/favicon-16x16.png",
        sizes: "16x16",
        type: "image/png",
      },
      {
        url: "/favicon-32x32.png",
        sizes: "32x32",
        type: "image/png",
      },
    ],
    apple: "/apple-touch-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${fontSans.variable} ${fontMono.variable} font-sans antialiased`}
      >
        <ClerkProvider
          appearance={{
            variables: {
              colorPrimary: "#3C82F6",
            },
          }}
        >
          <Providers>
            <Toaster />
            {children}
          </Providers>
        </ClerkProvider>
      </body>
    </html>
  );
}
