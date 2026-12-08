import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { requireOrg, requireRole } from "../lib/auth";
import { normalizeAllowedOrigins } from "../lib/widgetOrigin";

export const upsert = mutation({
  args: {
    greetMessage: v.string(),
    allowedOrigins: v.array(v.string()),
    defaultSuggestions: v.object({
      suggestion1: v.optional(v.string()),
      suggestion2: v.optional(v.string()),
      suggestion3: v.optional(v.string()),
    }),
    vapiSettings: v.object({
      assistantId: v.optional(v.string()),
      phoneNumber: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireRole(ctx, "admin");
    const allowedOrigins = normalizeAllowedOrigins(args.allowedOrigins);

    const existingWidgetSettings = await ctx.db
      .query("widgetSettings")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", orgId))
      .unique();

    if (existingWidgetSettings) {
      await ctx.db.patch(existingWidgetSettings._id, {
        greetMessage: args.greetMessage,
        allowedOrigins,
        defaultSuggestions: args.defaultSuggestions,
        vapiSettings: args.vapiSettings,
      });
    } else {
      await ctx.db.insert("widgetSettings", {
        organizationId: orgId,
        greetMessage: args.greetMessage,
        allowedOrigins,
        defaultSuggestions: args.defaultSuggestions,
        vapiSettings: args.vapiSettings,
      });
    }
  },
});


export const getOne = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireOrg(ctx);

    const widgetSettings = await ctx.db
      .query("widgetSettings")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", orgId))
      .unique();

    return widgetSettings;
  },
});
