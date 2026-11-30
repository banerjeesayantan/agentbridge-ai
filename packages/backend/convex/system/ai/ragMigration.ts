import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { internalAction, internalMutation, internalQuery } from "../../_generated/server";
import type { NamespaceId } from "@convex-dev/rag";
import legacyRag, { cloudflareRag } from "./rag";

export const getStatus = internalQuery({
  args: { organizationId: v.string() },
  handler: async (ctx, args): Promise<Doc<"ragMigrations"> | null> =>
    ctx.db.query("ragMigrations")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", args.organizationId))
      .unique(),
});

export const getById = internalQuery({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<Doc<"ragMigrations"> | null> => ctx.db.get(args.migrationId),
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

    // Do not begin while an upload is between reservation and RAG commit.
    const activeUpload = await ctx.db.query("fileUploads")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (activeUpload) {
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
        limit: 1000,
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

    const now = Date.now();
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

export const runBatch = internalAction({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.runQuery(internal.system.ai.ragMigration.getById, {
      migrationId: args.migrationId,
    });
    if (!migration || migration.status !== "running") return;
    if (!migration.targetNamespace) {
      await ctx.runMutation(internal.system.ai.ragMigration.fail, {
        migrationId: args.migrationId,
        error: "The migration target namespace is missing. Start a fresh migration.",
      });
      return;
    }

    try {
      const page = await legacyRag.list(ctx, {
        namespaceId: migration.sourceNamespaceId as NamespaceId,
        paginationOpts: { cursor: migration.cursor ?? null, numItems: 1 },
        status: "ready",
      });
      const entry = page.page[0];
      if (!entry) {
        await ctx.runMutation(internal.system.ai.ragMigration.complete, { migrationId: args.migrationId });
        return;
      }

      const entryId = entry.entryId;
      const key = entry.key ?? `legacy-entry:${entryId}`;
      const existing = entry.contentHash
        ? await cloudflareRag.findEntryByContentHash(ctx, {
            namespace: migration.targetNamespace,
            key,
            contentHash: entry.contentHash,
          })
        : null;

      if (!existing || existing.status !== "ready") {
        let chunkCount = 0;
        async function* sourceChunks() {
          let cursor: string | null = null;
          while (true) {
            const chunkPage = await legacyRag.listChunks(ctx, {
              entryId,
              paginationOpts: { cursor, numItems: 50 },
              order: "asc",
            });
            for (const chunk of chunkPage.page) {
              chunkCount += 1;
              yield { text: chunk.text, metadata: chunk.metadata ?? {} };
            }
            if (chunkPage.isDone) break;
            cursor = chunkPage.continueCursor;
          }
        }

        const added = await cloudflareRag.add(ctx, {
          namespace: migration.targetNamespace,
          key,
          title: entry.title,
          metadata: entry.metadata,
          importance: entry.importance,
          filterValues: entry.filterValues,
          contentHash: entry.contentHash,
          chunks: sourceChunks(),
        });
        if (chunkCount === 0) throw new Error("The legacy entry contained no readable chunks.");
        if (added.status !== "ready") throw new Error(`Target entry did not become ready (status: ${added.status}).`);
      }

      await ctx.runMutation(internal.system.ai.ragMigration.advance, {
        migrationId: args.migrationId,
        cursor: page.continueCursor,
        isDone: page.isDone,
      });
    } catch (error) {
      await ctx.runMutation(internal.system.ai.ragMigration.fail, {
        migrationId: args.migrationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
});

export const advance = internalMutation({
  args: { migrationId: v.id("ragMigrations"), cursor: v.string(), isDone: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || migration.status !== "running") return;
    const now = Date.now();
    const migratedCount = migration.migratedCount + 1;
    if (args.isDone) {
      await ctx.db.patch(args.migrationId, {
        status: "completed",
        cursor: undefined,
        migratedCount,
        updatedAt: now,
        completedAt: now,
        lastError: undefined,
      });
      return;
    }
    await ctx.db.patch(args.migrationId, {
      cursor: args.cursor,
      migratedCount,
      updatedAt: now,
      lastError: undefined,
    });
    await ctx.scheduler.runAfter(0, internal.system.ai.ragMigration.runBatch, { migrationId: args.migrationId });
  },
});

export const complete = internalMutation({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || migration.status !== "running") return;
    const now = Date.now();
    await ctx.db.patch(args.migrationId, {
      status: "completed",
      updatedAt: now,
      completedAt: now,
      lastError: undefined,
    });
  },
});

export const fail = internalMutation({
  args: { migrationId: v.id("ragMigrations"), error: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || migration.status !== "running") return;
    await ctx.db.patch(args.migrationId, {
      status: "failed",
      updatedAt: Date.now(),
      lastError: args.error.slice(0, 500),
    });
  },
});

export const retry = internalMutation({
  args: { migrationId: v.id("ragMigrations") },
  handler: async (ctx, args): Promise<{ migrationId: Id<"ragMigrations">; status: "running" }> => {
    const migration = await ctx.db.get(args.migrationId);
    if (!migration || migration.status !== "failed") {
      throw new ConvexError({ code: "BAD_REQUEST", message: "Migration is not failed." });
    }
    await ctx.db.patch(args.migrationId, {
      status: "running",
      updatedAt: Date.now(),
      lastError: undefined,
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
    await ctx.db.patch(args.migrationId, {
      status: "cancelled",
      updatedAt: Date.now(),
      lastError: "Cancelled by organization administrator.",
    });
    return { migrationId: args.migrationId, status: "cancelled" as const };
  },
});
