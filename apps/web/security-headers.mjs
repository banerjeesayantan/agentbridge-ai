/**
 * Response headers for the DASHBOARD app only (apps/web). The customer widget is a
 * separate app that must stay embeddable, so nothing here is applied to it.
 *
 * Deliberately minimal and low-risk: no script/style/connect CSP directives, because
 * Clerk, Convex, Sentry and Vercel need origins that cannot be validated without a
 * browser. `frame-ancestors 'none'` restricts ONLY who may embed the dashboard.
 */
export const dashboardSecurityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Clickjacking: the dashboard must never be framed (legacy header + modern CSP directive).
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

export async function dashboardHeaders() {
  return [{ source: "/:path*", headers: dashboardSecurityHeaders }];
}
