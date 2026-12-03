import { embed } from "ai";
import { ConvexError } from "convex/values";
import { action, query } from "../_generated/server";
import { internal } from "../_generated/api";
import { requireRole } from "../lib/auth";
import { isStalled } from "../lib/ragMigrationPolicy";
import type { Doc, Id } from "../_generated/dataModel";
import {
  CLOUDFLARE_EMBEDDING_DIMENSION,
  CLOUDFLARE_EMBEDDING_MODEL,
  cloudflareEmbeddingModel,
} from "../system/ai/rag";

async function verifyCloudflareEmbeddings(): Promise<number> {
  if (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN) {
    throw new ConvexError({
      code: "FAILED_PRECONDITION",
      message: "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be configured before migration.",
    });
  }
  const { embedding } = await embed({
    model: cloudflareEmbeddingModel,
    value: "AgentBridge Cloudflare RAG connectivity check.",
  });
  if (embedding.length !== CLOUDFLARE_EMBEDDING_DIMENSION) {
    throw new ConvexError({
      code: "BAD_GATEWAY",
      message: `Cloudflare returned ${embedding.length} dimensions; expected ${CLOUDFLARE_EMBEDDING_DIMENSION}.`,
    });
  }
  return embedding.length;
}

export const testCloudflareEmbeddings = action({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, "admin");
    const dimension = await verifyCloudflareEmbeddings();
    return { ok: true, model: CLOUDFLARE_EMBEDDING_MODEL, dimension };
  },
});

export const start = action({
  args: {},
  handler: async (ctx): Promise<{ migrationId: Id<"ragMigrations">; status: "running" | "completed" | "failed" }> => {
    const auth = await requireRole(ctx, "admin");
    await verifyCloudflareEmbeddings();
    return ctx.runMutation(internal.system.ai.ragMigration.start, {
      organizationId: auth.orgId,
    });
  },
});

export const retry = action({
  args: {},
  handler: async (ctx): Promise<{ migrationId: Id<"ragMigrations">; status: "running" | "completed" | "failed" }> => {
    const auth = await requireRole(ctx, "admin");
    await verifyCloudflareEmbeddings();
    const migration = (await ctx.runQuery(internal.system.ai.ragMigration.getStatus, {
      organizationId: auth.orgId,
    })) as Doc<"ragMigrations"> | null;
    if (!migration || (migration.status !== "failed" && !isStalled(migration, Date.now()))) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "There is no failed or stalled knowledge-base migration to retry.",
      });
    }
    if (!migration.targetNamespace) {
      return ctx.runMutation(internal.system.ai.ragMigration.start, {
        organizationId: auth.orgId,
      });
    }
    return ctx.runMutation(internal.system.ai.ragMigration.retry, {
      migrationId: migration._id,
    });
  },
});

type MigrationStatusResult = {
  status: "running" | "completed" | "failed" | "cancelled";
  migratedCount: number;
  expectedCount: number;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  lastError?: string;
} | null;

export const status = query({
  args: {},
  handler: async (ctx): Promise<MigrationStatusResult> => {
    const { orgId } = await requireRole(ctx, "admin");
    const migration = await ctx.db
      .query("ragMigrations")
      .withIndex("by_organization_id", (q) => q.eq("organizationId", orgId))
      .unique();
    if (!migration) return null;
    return {
      status: migration.status === "completed" && !migration.targetNamespace ? "failed" : migration.status,
      migratedCount: migration.migratedCount,
      expectedCount: migration.expectedCount,
      startedAt: migration.startedAt,
      updatedAt: migration.updatedAt,
      completedAt: migration.completedAt,
      lastError: migration.lastError ?? (migration.status === "completed" && !migration.targetNamespace
        ? "This is an older migration record without a target namespace. Start a fresh migration."
        : undefined),
    };
  },
});

export const cancel = action({
  args: {},
  handler: async (ctx): Promise<{ migrationId: Id<"ragMigrations">; status: "cancelled" }> => {
    const auth = await requireRole(ctx, "admin");
    const migration = (await ctx.runQuery(internal.system.ai.ragMigration.getStatus, {
      organizationId: auth.orgId,
    })) as Doc<"ragMigrations"> | null;
    if (!migration || (migration.status !== "running" && migration.status !== "failed")) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "There is no running or failed migration to cancel.",
      });
    }
    return ctx.runMutation(internal.system.ai.ragMigration.cancel, {
      migrationId: migration._id,
    });
  },
});
