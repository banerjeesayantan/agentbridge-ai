import { ConvexError, v, type Value } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
} from "../../_generated/server";
import type { NamespaceId } from "@convex-dev/rag";
import legacyRag, { cloudflareRag } from "./rag";
import { listWrites, liveUploads, resolveDeletionIntents } from "../../lib/knowledgeWrites";
import {
  BATCH_LEASE_MS,
  MAX_MIGRATION_ENTRIES,
  canClaim,
  compareChunkTexts,
  entryIdentity,
  evaluateReconciliation,
  holdsLease,
  isCurrentCursor,
  isStalled,
  planTargetRepair,
  reconcileEntries,
  type EntryFingerprint,
} from "../../lib/ragMigrationPolicy";

type MigrationDoc = Doc<"ragMigrations">;
type RagLike = typeof legacyRag;

const guardArgs = {
  migrationId: v.id("ragMigrations"),
  // The run (target namespace) and lease this call was issued under. A call
  // from an older run, a cancelled run or a superseded lease is ignored.
  targetNamespace: v.string(),
  leaseToken: v.string(),
};

const fingerprint = (e: {
  entryId: string;
  key?: string;
  contentHash?: string;
  title?: string;
}): EntryFingerprint => ({
  entryId: e.entryId,
  key: e.key,
  contentHash: e.contentHash,
  title: e.title,
});

/** Ready entries of a namespace; null when more than the migration ceiling. */
async function listReady(
  ctx: Parameters<RagLike["list"]>[0],
  rag: RagLike,
  namespaceId: string,
): Promise<EntryFingerprint[] | null> {
  if (!namespaceId) return [];
  const out: EntryFingerprint[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: Awaited<ReturnType<RagLike["list"]>> = await rag.list(ctx, {
      namespaceId: namespaceId as NamespaceId,
      paginationOpts: { cursor, numItems: 100 },
      status: "ready",
    });
    out.push(...page.page.map(fingerprint));
    if (out.length > MAX_MIGRATION_ENTRIES) return null;
    if (page.isDone) return out;
    cursor = page.continueCursor;
  }
}

async function readChunks(
  ctx: Parameters<RagLike["listChunks"]>[0],
  rag: RagLike,
  entryId: Parameters<RagLike["listChunks"]>[1]["entryId"],
): Promise<Array<{ text: string; metadata: Record<string, Value> }>> {
  const out: Array<{ text: string; metadata: Record<string, Value> }> = [];
  let cursor: string | null = null;
  for (;;) {
    const page: Awaited<ReturnType<RagLike["listChunks"]>> = await rag.listChunks(ctx, {
      entryId,
      paginationOpts: { cursor, numItems: 50 },
      order: "asc",
    });
    for (const chunk of page.page) out.push({ text: chunk.text, metadata: (chunk.metadata ?? {}) as Record<string, Value> });
    if (page.isDone) return out;
    cursor = page.continueCursor;
  }
}

export const getStatus = internalQuery({
  args: { organizationId: v.string() },
  handler: async (ctx, args): Promise<MigrationDoc | null> =>
    ctx.db.query("ragMigrations")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", args.organizationId))
      .unique(),
});

export const getById = internalQuery({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<MigrationDoc | null> => ctx.db.get(args.migrationId),
});

export const start = internalMutation({
  args: { organizationId: v.string() },
  handler: async (ctx, args): Promise<{ migrationId: Id<"ragMigrations">; status: "running" | "completed" | "failed" }> => {
    const existing = await ctx.db.query("ragMigrations")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", args.organizationId))
      .unique();

    // Older partial migration rows did not record a target namespace. Do not
    // resume or activate those rows; rebuild them in a fresh isolated namespace.
    if (existing?.targetNamespace && (existing.status === "running" || existing.status === "completed")) {
      return { migrationId: existing._id, status: existing.status };
    }
    if (existing?.targetNamespace && existing.status === "failed") {
      return { migrationId: existing._id, status: "failed" };
    }

    // Do not begin while ANY accepted knowledge-base write is unfinished. This
    // reads the whole organization registry in this transaction, so an upload
    // or deletion accepted concurrently conflicts with it instead of racing it.
    const now = Date.now();
    //  - deletions: the component may still be deleting chunks in the background
    //    (the entry stays "ready" but partial), so wait until each is confirmed gone.
    if ((await resolveDeletionIntents(ctx, args.organizationId, now, { redrive: true })) > 0) {
      throw new ConvexError({
        code: "CONFLICT",
        message: "Wait for the pending file deletion to finish before starting migration.",
      });
    }
    //  - uploads: a lease that is expired (never renewed) was abandoned and is ignored.
    if (liveUploads(await listWrites(ctx, args.organizationId), now).length > 0) {
      throw new ConvexError({
        code: "CONFLICT",
        message: "Wait for the current knowledge-base upload to finish before starting migration.",
      });
    }

    const sourceNamespace = await legacyRag.getNamespace(ctx, { namespace: args.organizationId });

    let expectedCount = 0;
    if (sourceNamespace) {
      const sourceEntries = await legacyRag.list(ctx, {
        namespaceId: sourceNamespace.namespaceId,
        limit: MAX_MIGRATION_ENTRIES,
        status: "ready",
      });
      if (!sourceEntries.isDone) {
        throw new ConvexError({
          code: "BAD_REQUEST",
          message: "This knowledge base contains more than 1,000 entries; contact support before migration.",
        });
      }
      expectedCount = sourceEntries.page.length;
    }

    // A fresh target namespace isolates retries after cancellation from stale partial copies.
    const targetNamespaceName = `${args.organizationId}__cloudflare__${now}`;
    const targetNamespace = await cloudflareRag.getOrCreateNamespace(ctx, {
      namespace: targetNamespaceName,
      status: "ready",
    });
    const status = expectedCount > 0 ? "running" : "completed";
    const values = {
      organizationId: args.organizationId,
      status,
      sourceNamespaceId: sourceNamespace?.namespaceId ?? "",
      targetNamespaceId: targetNamespace.namespaceId,
      targetNamespace: targetNamespaceName,
      cursor: undefined,
      migratedCount: 0,
      expectedCount,
      startedAt: now,
      updatedAt: now,
      completedAt: status === "completed" ? now : undefined,
      lastError: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
    } as const;

    const migrationId = existing
      ? existing._id
      : await ctx.db.insert("ragMigrations", values);
    if (existing) await ctx.db.patch(existing._id, values);
    if (status === "running") {
      await ctx.scheduler.runAfter(0, internal.system.ai.ragMigration.runBatch, { migrationId });
    }
    return { migrationId, status };
  },
});

/**
 * Take the migration's single batch lease. Returns null when the migration is
 * not running or another live batch already holds the lease, so two batches
 * can never process the same entry.
 */
export const claimBatch = internalMutation({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<{ migration: MigrationDoc; leaseToken: string } | null> => {
    const migration = await ctx.db.get(args.migrationId);
    const now = Date.now();
    if (!migration || !canClaim(migration, now)) return null;
    if (!migration.targetNamespace) {
      await ctx.db.patch(migration._id, {
        status: "failed",
        updatedAt: now,
        lastError: "The migration target namespace is missing. Start a fresh migration.",
        leaseToken: undefined,
        leaseExpiresAt: undefined,
      });
      return null;
    }
    const leaseToken = `${now.toString(36)}-${Math.random().toString(36).slice(2)}`;
    await ctx.db.patch(migration._id, { leaseToken, leaseExpiresAt: now + BATCH_LEASE_MS });
    return { migration: { ...migration, leaseToken, leaseExpiresAt: now + BATCH_LEASE_MS }, leaseToken };
  },
});

/** Copy one entry to the target (idempotently) and verify it chunk by chunk. */
async function copyAndVerifyEntry(
  ctx: ActionCtx,
  migration: MigrationDoc,
  entry: Awaited<ReturnType<RagLike["list"]>>["page"][number],
): Promise<void> {
  const key = entryIdentity(entry);
  const targetNamespace = migration.targetNamespace!;
  const sourceChunks = await readChunks(ctx, legacyRag, entry.entryId);
  const sourceTexts = sourceChunks.map((c) => c.text);
  if (sourceTexts.length === 0) throw new Error("The legacy entry contained no readable chunks.");

  const existing = entry.contentHash
    ? await cloudflareRag.findEntryByContentHash(ctx, {
        namespace: targetNamespace,
        key,
        contentHash: entry.contentHash,
      })
    : null;

  let targetEntryId: typeof entry.entryId;
  if (existing && existing.status === "ready") {
    targetEntryId = existing.entryId;
  } else {
    const added = await cloudflareRag.add(ctx, {
      namespace: targetNamespace,
      key,
      title: entry.title,
      metadata: entry.metadata,
      importance: entry.importance,
      filterValues: entry.filterValues,
      contentHash: entry.contentHash,
      chunks: sourceChunks,
    });
    if (added.status !== "ready") {
      throw new Error(`Target entry did not become ready (status: ${added.status}).`);
    }
    targetEntryId = added.entryId;
  }

  // Verify what is actually stored, not what add() reported.
  const stored = await cloudflareRag.getEntry(ctx, { entryId: targetEntryId });
  if (!stored || stored.status !== "ready") throw new Error(`Target entry for "${key}" is not ready.`);
  if (stored.key !== key) throw new Error(`Target entry key mismatch for "${key}".`);
  if (entry.contentHash && stored.contentHash !== entry.contentHash) {
    throw new Error(`Content hash mismatch for "${key}".`);
  }
  const targetChunks = await readChunks(ctx, cloudflareRag, targetEntryId);
  const chunkCheck = compareChunkTexts(sourceTexts, targetChunks.map((c) => c.text));
  if (!chunkCheck.ok) throw new Error(`Chunk verification failed for "${key}": ${chunkCheck.error}`);
}

export const runBatch = internalAction({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<void> => {
    const claim = await ctx.runMutation(internal.system.ai.ragMigration.claimBatch, {
      migrationId: args.migrationId,
    });
    if (!claim) return; // not running, or another batch holds the lease
    const { migration, leaseToken } = claim;
    const guard = {
      migrationId: args.migrationId,
      targetNamespace: migration.targetNamespace!,
      leaseToken,
    };

    try {
      const page = await legacyRag.list(ctx, {
        namespaceId: migration.sourceNamespaceId as NamespaceId,
        paginationOpts: { cursor: migration.cursor ?? null, numItems: 1 },
        status: "ready",
      });
      const entry = page.page[0];
      let done = !entry;

      if (entry) {
        await copyAndVerifyEntry(ctx, migration, entry);
        const advanced = await ctx.runMutation(internal.system.ai.ragMigration.advance, {
          ...guard,
          expectedCursor: migration.cursor ?? null,
          cursor: page.continueCursor,
          isDone: page.isDone,
        });
        if (!advanced.applied || !advanced.finalize) return;
        done = true;
      }

      if (done) {
        // Remove anything that must not exist in the (never yet active) target,
        // then let `complete` verify and decide activation atomically.
        const [source, target] = await Promise.all([
          listReady(ctx, legacyRag, migration.sourceNamespaceId),
          listReady(ctx, cloudflareRag, migration.targetNamespaceId),
        ]);
        if (source && target) {
          for (const entryId of planTargetRepair(source, target)) {
            await cloudflareRag.delete(ctx, { entryId: entryId as never });
          }
        }
        await ctx.runMutation(internal.system.ai.ragMigration.complete, guard);
      }
    } catch (error) {
      await ctx.runMutation(internal.system.ai.ragMigration.fail, {
        ...guard,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
});

export const advance = internalMutation({
  args: {
    ...guardArgs,
    // Cursor the batch was computed from; stale/duplicate batches are ignored.
    expectedCursor: v.union(v.string(), v.null()),
    cursor: v.string(),
    isDone: v.boolean(),
  },
  handler: async (ctx, args): Promise<{ applied: boolean; finalize: boolean }> => {
    const migration = await ctx.db.get(args.migrationId);
    const now = Date.now();
    if (
      !migration ||
      !holdsLease(migration, args, now) ||
      !isCurrentCursor(migration.cursor, args.expectedCursor)
    ) {
      return { applied: false, finalize: false };
    }
    if (args.isDone) {
      // Last entry copied: keep the lease so the same batch can finalize.
      await ctx.db.patch(args.migrationId, {
        cursor: args.cursor,
        migratedCount: migration.migratedCount + 1,
        updatedAt: now,
        leaseExpiresAt: now + BATCH_LEASE_MS,
        lastError: undefined,
      });
      return { applied: true, finalize: true };
    }
    await ctx.db.patch(args.migrationId, {
      cursor: args.cursor,
      migratedCount: migration.migratedCount + 1,
      updatedAt: now,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      lastError: undefined,
    });
    await ctx.scheduler.runAfter(0, internal.system.ai.ragMigration.runBatch, { migrationId: args.migrationId });
    return { applied: true, finalize: false };
  },
});

/**
 * The only path to "completed" (which is what switches the organization to the
 * Cloudflare namespace). It re-reads BOTH namespaces inside this transaction
 * and reconciles them by stable identity, content hash and title, so a write
 * that raced the migration either conflicts here or fails verification.
 */
export const complete = internalMutation({
  args: guardArgs,
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.db.get(args.migrationId);
    const now = Date.now();
    if (!migration || !holdsLease(migration, args, now)) return;

    // Defense in depth: start/delete/upload already prevent these while the
    // migration runs, but activation must never proceed with an unfinished
    // knowledge-base write, because the source could still change underneath it.
    const unfinishedDeletes = await resolveDeletionIntents(ctx, migration.organizationId, now, { redrive: false });
    const unfinishedUploads = liveUploads(await listWrites(ctx, migration.organizationId), now).length;
    if (unfinishedDeletes > 0 || unfinishedUploads > 0) {
      await ctx.db.patch(args.migrationId, {
        status: "failed",
        updatedAt: now,
        lastError:
          "A knowledge-base write was still in progress, so the organization was not switched. Retry the migration.",
        leaseToken: undefined,
        leaseExpiresAt: undefined,
      });
      return;
    }

    const [source, target] = await Promise.all([
      listReady(ctx, legacyRag, migration.sourceNamespaceId),
      listReady(ctx, cloudflareRag, migration.targetNamespaceId),
    ]);
    const check =
      !source || !target
        ? { ok: false as const, error: "Migration verification exceeded the supported entry limit." }
        : evaluateReconciliation(reconcileEntries(source, target));

    if (!check.ok) {
      await ctx.db.patch(args.migrationId, {
        status: "failed",
        updatedAt: now,
        lastError: check.error.slice(0, 500),
        leaseToken: undefined,
        leaseExpiresAt: undefined,
      });
      return;
    }
    await ctx.db.patch(args.migrationId, {
      status: "completed",
      cursor: undefined,
      updatedAt: now,
      completedAt: now,
      lastError: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
    });
  },
});

export const fail = internalMutation({
  args: { ...guardArgs, error: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || !holdsLease(migration, args, Date.now())) return;
    await ctx.db.patch(args.migrationId, {
      status: "failed",
      updatedAt: Date.now(),
      lastError: args.error.slice(0, 500),
      leaseToken: undefined,
      leaseExpiresAt: undefined,
    });
  },
});

/**
 * Restart a failed (or stalled) migration. The walk begins again from the first
 * entry in the SAME target namespace: entries already copied are verified and
 * skipped, missing or mismatched ones are rewritten, and the final step prunes
 * unexpected or duplicated target entries. Any batch from the failed attempt is
 * invalidated because its lease is cleared.
 */
export const retry = internalMutation({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<{ migrationId: Id<"ragMigrations">; status: "running" }> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || (migration.status !== "failed" && !isStalled(migration, Date.now()))) {
      throw new ConvexError({ code: "BAD_REQUEST", message: "Migration is not failed." });
    }
    await ctx.db.patch(args.migrationId, {
      status: "running",
      cursor: undefined,
      migratedCount: 0,
      updatedAt: Date.now(),
      lastError: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
    });
    await ctx.scheduler.runAfter(0, internal.system.ai.ragMigration.runBatch, { migrationId: args.migrationId });
    return { migrationId: args.migrationId, status: "running" as const };
  },
});

export const cancel = internalMutation({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<{ migrationId: Id<"ragMigrations">; status: "cancelled" }> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || (migration.status !== "running" && migration.status !== "failed")) {
      throw new ConvexError({ code: "BAD_REQUEST", message: "Migration cannot be cancelled in its current state." });
    }
    // Clearing the lease and leaving "cancelled" means any in-flight batch is
    // rejected by holdsLease/advance/complete, and routing never switches.
    await ctx.db.patch(args.migrationId, {
      status: "cancelled",
      updatedAt: Date.now(),
      lastError: "Cancelled by organization administrator.",
      leaseToken: undefined,
      leaseExpiresAt: undefined,
    });
    return { migrationId: args.migrationId, status: "cancelled" as const };
  },
});
