import { withSentryConfig } from "@sentry/nextjs";
import { dashboardHeaders } from "./security-headers.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@workspace/ui"],
  devIndicators: false,
  headers: dashboardHeaders,
};

export default withSentryConfig(nextConfig, {
  org: "enra-doo-o7",
  project: "echo-tutorial",
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: "/monitoring",
  disableLogger: true,
  automaticVercelMonitors: true,
});