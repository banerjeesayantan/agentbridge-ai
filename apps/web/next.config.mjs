import { withSentryConfig } from "@sentry/nextjs";
import { dashboardHeaders } from "./security-headers.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@workspace/ui"],
  devIndicators: false,
  headers: dashboardHeaders,
  async redirects() {
    return [
      {
        source: "/widget",
        destination: "https://agentbridge-widget.vercel.app/",
        permanent: false,
      },
      {
        source: "/widget/:path*",
        destination: "https://agentbridge-widget.vercel.app/:path*",
        permanent: false,
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/widget.js",
        destination: "https://agentbridge-embed.vercel.app/widget.iife.js",
      },
      {
        source: "/embed/widget.js",
        destination: "https://agentbridge-embed.vercel.app/widget.iife.js",
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: "enra-doo-o7",
  // Set this to the actual Sentry project slug when enabling source-map uploads.
  // Runtime event delivery continues to use the DSN in the Sentry init files.
  project: process.env.SENTRY_PROJECT,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: "/monitoring",
  disableLogger: true,
  automaticVercelMonitors: true,
});
