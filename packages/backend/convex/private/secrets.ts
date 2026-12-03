import { ConvexError, v } from "convex/values";
import { mutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { getEntitlements } from "../lib/entitlements";
import { requireRole } from "../lib/auth";

/** Vapi keys are short opaque tokens; anything larger is not a key. */
const MAX_KEY_LENGTH = 256;

/**
 * Store the organization's Vapi credentials. Credentials gate voice calls and
 * their billing, so only organization ADMINS may change them (a plain member
 * previously could overwrite them), and the payload is validated to exactly the
 * two expected string fields instead of arbitrary JSON forwarded to the secret store.
 */
export const upsert = mutation({
  args: {
    service: v.union(v.literal("vapi")),
    value: v.object({
      publicApiKey: v.string(),
      privateApiKey: v.string(),
    }),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireRole(ctx, "admin");

    const publicApiKey = args.value.publicApiKey.trim();
    const privateApiKey = args.value.privateApiKey.trim();
    if (
      !publicApiKey ||
      !privateApiKey ||
      publicApiKey.length > MAX_KEY_LENGTH ||
      privateApiKey.length > MAX_KEY_LENGTH
    ) {
      throw new ConvexError({
        code: "INVALID",
        message: "Both Vapi API keys are required and must be valid.",
      });
    }

    const entitlements = await getEntitlements(ctx, orgId);

    if (!entitlements.limits.voice) {
      throw new ConvexError({
        code: "PLAN_REQUIRED",
        message: "The voice assistant is not included in your current plan. Upgrade to enable it.",
      });
    }

    await ctx.scheduler.runAfter(0, internal.system.secrets.upsert, {
      service: args.service,
      organizationId: orgId,
      value: { publicApiKey, privateApiKey },
    });
  },
});
