import { internal } from "../_generated/api";
import type { DatabaseReader } from "../_generated/server";
import legacyRag, { cloudflareRag } from "../system/ai/rag";

type RagContext = Parameters<typeof legacyRag.list>[0];
type MigrationStatus = "running" | "completed" | "failed" | "cancelled" | null;
type MigrationState = {
  status: Exclude<MigrationStatus, null>;
  targetNamespace?: string;
} | null;

export type OrganizationRag = {
  rag: typeof legacyRag;
  namespace: string;
  migrationStatus: MigrationStatus;
  provider: "legacy" | "cloudflare";
};

function routeFromMigration(migration: MigrationState, organizationId: string): OrganizationRag {
  const useCloudflare =
    migration?.status === "completed" && !!migration.targetNamespace;
  const migrationStatus: MigrationStatus =
    migration?.status === "completed" && !migration.targetNamespace
      ? "failed"
      : migration?.status ?? null;

  return {
    rag: useCloudflare ? (cloudflareRag as typeof legacyRag) : legacyRag,
    namespace: useCloudflare ? migration!.targetNamespace! : organizationId,
    migrationStatus,
    provider: useCloudflare ? "cloudflare" : "legacy",
  };
}

/**
 * Same routing decision, read with `ctx.db` directly. Use this inside a
 * mutation whose correctness depends on the migration state: the read joins
 * that transaction's read set, so a concurrent migration start conflicts with
 * it (OCC) instead of racing it, with no reliance on how `ctx.runQuery`
 * nests transactions.
 */
export async function getRagForOrganizationTx(
  ctx: { db: DatabaseReader },
  organizationId: string,
): Promise<OrganizationRag> {
  const migration = await ctx.db
    .query("ragMigrations")
    .withIndex("by_organization_id", (q) => q.eq("organizationId", organizationId))
    .unique();
  return routeFromMigration(migration as MigrationState, organizationId);
}

export async function getRagForOrganization(
  ctx: RagContext,
  organizationId: string,
): Promise<OrganizationRag> {
  const migration = (await ctx.runQuery(
    internal.system.ai.ragMigration.getStatus,
    { organizationId },
  )) as MigrationState;
  return routeFromMigration(migration, organizationId);
}
