import { internal } from "../_generated/api";
import legacyRag, { cloudflareRag } from "../system/ai/rag";

type RagContext = Parameters<typeof legacyRag.list>[0];

export async function getRagForOrganization(ctx: RagContext, organizationId: string) {
  const migration = await ctx.runQuery(
    internal.system.ai.ragMigration.getStatus,
    { organizationId },
  );

  return {
    rag: migration?.status === "completed" ? cloudflareRag : legacyRag,
    migrationStatus: migration?.status ?? null,
  };
}
