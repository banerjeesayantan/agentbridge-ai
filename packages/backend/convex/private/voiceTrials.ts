
import { query } from "../_generated/server";
import { requireOrg } from "../lib/auth";

/**
 * Customer-facing Free voice trial status.
 * Organization scope comes exclusively from the authenticated identity.
 */
export const status = query({
  args: {},
  handler: async (ctx) => {
    const { orgId: organizationId } = await requireOrg(ctx);

    const demoEnabled = Boolean(
      process.env.VAPI_DEMO_ASSISTANT_ID?.trim(),
    );

    const trial = await ctx.db
      .query("voiceTrials")
      .withIndex("by_organization_id", (q) =>
        q.eq("organizationId", organizationId),
      )
      .unique();

    return {
      demoEnabled,
      trialUsed: trial !== null,
    };
  },
});
