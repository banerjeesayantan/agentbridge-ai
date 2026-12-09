import { requireOrg } from "../lib/auth";
import { internal } from "../_generated/api";
import { ConvexError, v } from "convex/values";
import { action, query } from "../_generated/server";
import { polarRequest } from "../lib/polarApi";
import { getEntitlements, resolveEntitlements } from "../lib/entitlements";
import { readVoiceBudgetConfig } from "../lib/voiceBudget";

/**
 * Customer-facing voice budget. Scoped to the caller's own organization (from
 * the verified identity, never an argument). It exposes this organization's
 * allowance and usage only: no provider balance, no other organization's
 * wallet, no platform revenue or profit.
 */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const { orgId: organizationId } = await requireOrg(ctx);

    const ent = await getEntitlements(ctx, organizationId);
    const paidPlan = ent.plan === "pro" || ent.plan === "enterprise";

    const control = await ctx.db
      .query("orgVoiceControls")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", organizationId))
      .first();
    const assistant = await ctx.db
      .query("managedAssistants")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", organizationId))
      .first();

    // New prepaid wallets are durable (periodStart = 0). Fall back to the
    // caller's current subscription-period wallet for legacy rows that have
    // not yet been migrated by the next paid-call authorization.
    const durableWallet = await ctx.db
      .query("voiceWallets")
      .withIndex("by_organization_id_and_period_start", (q) =>
        q.eq("organizationId", organizationId).eq("periodStart", 0),
      )
      .unique();
    const wallet = durableWallet ?? await ctx.db
      .query("voiceWallets")
      .withIndex("by_organization_id_and_period_start", (q) =>
        q.eq("organizationId", organizationId).eq("periodStart", ent.periodStart),
      )
      .unique();

    // Before the first call creates a wallet row, report the configured
    // subscription allowance that reserveCall will grant. This is read-only;
    // the actual ledger grant remains inside ensureWallet.
    const voiceConfig = readVoiceBudgetConfig(process.env);
    const configuredPlanBudget =
      ent.plan === "enterprise" ? voiceConfig.planBudgetMicro.enterprise :
      ent.plan === "pro" ? voiceConfig.planBudgetMicro.pro : 0;
    const budgetMicro = wallet?.budgetMicro ?? configuredPlanBudget;
    const spentMicro = wallet?.spentMicro ?? 0;
    const reservedMicro = wallet?.reservedMicro ?? 0;

    const recent = await ctx.db
      .query("voiceUsage")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(20);

    let status: "available" | "plan_required" | "suspended" | "not_set_up" | "budget_used";
    if (!paidPlan || !ent.limits.voice) status = "plan_required";
    else if (control?.suspended) status = "suspended";
    else if (!assistant) status = "not_set_up";
    else if (budgetMicro - spentMicro - reservedMicro <= 0) status = "budget_used";
    else status = "available";

    return {
      plan: ent.plan,
      status,
      periodStart: ent.periodStart,
      periodEnd: ent.periodEnd,
      budgetMicro,
      spentMicro,
      reservedMicro,
      remainingMicro: Math.max(0, budgetMicro - spentMicro - reservedMicro),
      pendingCostCalls: recent.filter((u) => u.costStatus === "pending").length,
      recentCalls: recent.map((u) => ({
        endedAtMs: u.endedAtMs ?? u.createdAt,
        durationSeconds: u.durationSeconds ?? null,
        chargeMicro: u.customerChargeMicro ?? null,
        costStatus: u.costStatus,
      })),
    };
  },
});


/**
 * Create a one-time Polar checkout for prepaid voice credits.
 * Only a verified Polar order webhook credits the wallet; redirects never do.
 */
export const createCreditCheckout = action({
  args: { amountCents: v.number() },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const { orgId } = await requireOrg(ctx);
    const subscription = await ctx.runQuery(internal.system.subscriptions.getByOrganizationId, { organizationId: orgId });
    const entitlements = resolveEntitlements(subscription, Date.now());
    if ((entitlements.plan !== "pro" && entitlements.plan !== "enterprise") || !entitlements.limits.voice) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Upgrade to a voice-enabled plan before adding voice credits." });
    }
    const identity = await ctx.auth.getUserIdentity();
    if (!Number.isSafeInteger(args.amountCents) || args.amountCents < 500 || args.amountCents > 50_000) {
      throw new ConvexError({ code: "BAD_REQUEST", message: "Choose a voice credit amount between $5 and $500 USD." });
    }
    const productId = process.env.POLAR_VOICE_CREDITS_PRODUCT_ID?.trim();
    const appUrl = process.env.APP_URL?.trim();
    if (!productId || !process.env.POLAR_ACCESS_TOKEN?.trim() || !appUrl) {
      throw new ConvexError({ code: "CONFIG_MISSING", message: "Prepaid voice credits are not configured yet." });
    }
    const base = appUrl.replace(/\/+$/, "");
    try {
      const checkout = await polarRequest<{ url: string }>("/v1/checkouts/", {
        method: "POST",
        body: {
          products: [productId],
          amount: args.amountCents,
          currency: "usd",
          external_customer_id: orgId,
          ...(typeof identity?.email === "string" ? { customer_email: identity.email } : {}),
          metadata: { purpose: "voice_credit_topup", organizationId: orgId },
          success_url: base + "/billing?voice_credits=processing",
          return_url: base + "/billing?voice_credits=cancelled",
          allow_trial: false,
          allow_discount_codes: false,
        },
      });
      if (!checkout.url || !/^https:\/\//i.test(checkout.url)) throw new Error("Polar returned an invalid checkout URL.");
      return { url: checkout.url };
    } catch (error) {
      console.error("Polar voice-credit checkout failed", error instanceof Error ? error.message : error);
      throw new ConvexError({ code: "BAD_GATEWAY", message: "Couldn't start the voice credit checkout. Please try again." });
    }
  },
});
