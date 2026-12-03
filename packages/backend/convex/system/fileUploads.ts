import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { countKnowledgeFiles } from "../lib/knowledgeFiles";
import { getRagForOrganizationTx } from "../lib/ragProvider";
import {
  DELETE_REDRIVE_MS,
  LEASE_MS,
  MAX_DELETE_REDRIVES,
  listWrites,
  liveUploads,
  resolveDeletionIntents,
  rowKind,
} from "../lib/knowledgeWrites";

/** Initial upload lease. Kept as an export for existing callers. */
export const SLOT_TTL_MS = LEASE_MS;

/**
 * Atomically reserve one knowledge-file slot. Existing files and in-flight
 * uploads both count, and the check + insert happen in ONE transaction, so
 * concurrent uploads cannot jointly exceed the plan's limit.
 */
export const reserveSlot = internalMutation({
  args: { organizationId: v.string(), key: v.string(), limit: v.number() },
  handler: async (ctx, args) => {
    const now = Date.now();

    // Knowledge-base writes are paused while this organization's RAG migration
    // is running or needs attention. Checked in the SAME transaction as the
    // reservation: a migration can only start after an upload's reservation is
    // visible to it, and an upload can only reserve while no migration is active.
    const migration = await ctx.db
      .query("ragMigrations")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (migration && (migration.status === "running" || migration.status === "failed")) {
      return { ok: false as const, reason: "migration" as const };
    }

    const existing = await countKnowledgeFiles(ctx, args.organizationId, args.limit);
    const inFlight = liveUploads(await listWrites(ctx, args.organizationId), now).length;

    const used = existing + inFlight;
    if (used >= args.limit) return { ok: false as const, reason: "limit" as const, used, limit: args.limit };

    const slotId = await ctx.db.insert("fileUploads", {
      organizationId: args.organizationId,
      key: args.key,
      createdAt: now,
      kind: "upload",
      leaseExpiresAt: now + LEASE_MS,
    });
    return { ok: true as const, slotId };
  },
});

/**
 * Renew an upload's lease and confirm it may still write to the namespace it
 * captured. Called at stage boundaries and immediately before the RAG write.
 * Refuses if a migration is running/failed or if routing changed since the
 * upload began (so a stale upload can never write into the old namespace).
 * While this succeeds the lease is >= LEASE_MS ahead, which exceeds the 10-minute
 * action limit, so migration cannot start under a live upload.
 */
export const renewSlot = internalMutation({
  args: {
    slotId: v.id("fileUploads"),
    expectedNamespace: v.string(),
    expectedProvider: v.union(v.literal("legacy"), v.literal("cloudflare")),
  },
  handler: async (ctx, args): Promise<{ ok: true } | { ok: false; reason: "lost" | "migration" | "rerouted" }> => {
    const slot = await ctx.db.get(args.slotId);
    if (!slot || rowKind(slot) !== "upload") return { ok: false, reason: "lost" };
    const route = await getRagForOrganizationTx(ctx, slot.organizationId);
    if (route.migrationStatus === "running" || route.migrationStatus === "failed") {
      return { ok: false, reason: "migration" };
    }
    if (route.namespace !== args.expectedNamespace || route.provider !== args.expectedProvider) {
      return { ok: false, reason: "rerouted" };
    }
    await ctx.db.patch(slot._id, { leaseExpiresAt: Date.now() + LEASE_MS });
    return { ok: true };
  },
});

export const releaseSlot = internalMutation({
  args: { slotId: v.id("fileUploads") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.slotId);
    if (row) await ctx.db.delete(row._id);
  },
});

/**
 * Confirm accepted deletions finished (clearing their intents), re-drive stale
 * ones, and keep rescheduling until none remain or the re-drive budget is spent.
 */
export const sweepDeletions = internalMutation({
  args: { organizationId: v.string() },
  handler: async (ctx, args): Promise<{ pending: number }> => {
    const now = Date.now();
    const pending = await resolveDeletionIntents(ctx, args.organizationId, now, { redrive: true });
    if (pending > 0) {
      const rows = await listWrites(ctx, args.organizationId);
      const retryable = rows.some((r) => rowKind(r) === "delete" && (r.attempts ?? 0) < MAX_DELETE_REDRIVES);
      if (retryable) {
        await ctx.scheduler.runAfter(DELETE_REDRIVE_MS, internal.system.fileUploads.sweepDeletions, {
          organizationId: args.organizationId,
        });
      } else {
        console.error("ALERT: knowledge-file deletion did not complete", { organizationId: args.organizationId, pending });
      }
    }
    return { pending };
  },
});
