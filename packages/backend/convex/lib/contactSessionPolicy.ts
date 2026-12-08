import { ConvexError } from "convex/values";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";

export interface ContactSessionDetails {
  name: string;
  email: string;
}

/** Normalize and validate visitor-controlled contact details on the server. */
export function normalizeContactDetails(
  name: string,
  email: string,
): ContactSessionDetails {
  const normalizedName = name.trim();
  const normalizedEmail = email.trim().toLowerCase();

  if (!normalizedName || normalizedName.length > 120) {
    throw new Error("Name must contain between 1 and 120 characters.");
  }

  if (
    normalizedEmail.length > 254 ||
    !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalizedEmail)
  ) {
    throw new Error("A valid email address is required.");
  }

  return { name: normalizedName, email: normalizedEmail };
}

/** Session validity is strict: a session expires at its expiry timestamp. */
export function isContactSessionActive(expiresAt: number, now: number): boolean {
  return expiresAt > now;
}

/**
 * Re-check the installation and organization on every visitor capability use.
 * Preview sessions are explicitly marked when created from an admin-minted
 * preview token; ordinary sessions must still match the current origin allowlist.
 */
export async function isContactSessionInstallationActive(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  session: Doc<"contactSessions">,
  now: number = Date.now(),
): Promise<boolean> {
  if (!isContactSessionActive(session.expiresAt, now)) return false;

  const organization = await ctx.db
    .query("organizations")
    .withIndex("by_clerk_org_id", (q) => q.eq("clerkOrgId", session.organizationId))
    .first();
  if (organization?.status !== "active") return false;

  if (session.preview === true) return true;
  if (!session.installationOrigin) return false;

  const settings = await ctx.db
    .query("widgetSettings")
    .withIndex("by_organization_id", (q) => q.eq("organizationId", session.organizationId))
    .unique();

  return Boolean(settings?.allowedOrigins?.includes(session.installationOrigin));
}
