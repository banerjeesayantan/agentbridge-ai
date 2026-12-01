import { internal } from "../_generated/api";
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
};

export async function getRagForOrganization(
  ctx: RagContext,
  organizationId: string,
): Promise<OrganizationRag> {
  const migration = (await ctx.runQuery(
    internal.system.ai.ragMigration.getStatus,
    { organizationId },
  )) as MigrationState;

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
  };
}
