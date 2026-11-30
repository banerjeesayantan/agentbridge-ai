import { internal } from "../_generated/api";
import legacyRag, { cloudflareRag } from "../system/ai/rag";

type RagContext = Parameters<typeof legacyRag.list>[0];

export async function getRagForOrganization(ctx: RagContext, organizationId: string) {
  const migration = await ctx.runQuery(
    internal.system.ai.ragMigration.getStatus,
    { organizationId },
  );

  const useCloudflare = migration?.status === "completed" && !!migration.targetNamespace;
  const migrationStatus =
    migration?.status === "completed" && !migration.targetNamespace
      ? "failed"
      : migration?.status ?? null;
  return {
    rag: useCloudflare ? cloudflareRag : legacyRag,
    namespace: useCloudflare ? migration.targetNamespace! : organizationId,
    migrationStatus,
  };
}
