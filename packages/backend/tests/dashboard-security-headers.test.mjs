import assert from "node:assert/strict";
import test from "node:test";
import { dashboardHeaders, dashboardSecurityHeaders } from "../../../apps/web/security-headers.mjs";

const byKey = Object.fromEntries(dashboardSecurityHeaders.map((h) => [h.key.toLowerCase(), h.value]));

test("dashboard responses forbid framing (clickjacking) via both header and CSP", () => {
  assert.equal(byKey["x-frame-options"], "DENY");
  assert.equal(byKey["content-security-policy"], "frame-ancestors 'none'");
});

test("dashboard responses disable MIME sniffing and limit referrers", () => {
  assert.equal(byKey["x-content-type-options"], "nosniff");
  assert.equal(byKey["referrer-policy"], "strict-origin-when-cross-origin");
});

test("headers apply to every dashboard route", async () => {
  const rules = await dashboardHeaders();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].source, "/:path*");
  assert.deepEqual(rules[0].headers, dashboardSecurityHeaders);
});

test("the CSP is frame-ancestors only, so it cannot break Clerk, Convex or Sentry", () => {
  assert.doesNotMatch(byKey["content-security-policy"], /script-src|default-src|connect-src|style-src/);
});
