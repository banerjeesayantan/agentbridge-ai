import { createTool } from "@convex-dev/agent";
import z from "zod";
import { internal } from "../../../_generated/api";
import { getRagForOrganization } from "../../../lib/ragProvider";

const MAX_KNOWLEDGE_CONTEXT_CHARS = 12_000;

export const search = createTool({
  description: "Search the organization's knowledge base for relevant information to answer user questions.",
  args: z.object({
    query: z.string().describe("The search query to find relevant information"),
  }),
  handler: async (ctx, args) => {
    if (!ctx.threadId) return "Missing thread ID";

    const conversation = await ctx.runQuery(
      internal.system.conversations.getByThreadId,
      { threadId: ctx.threadId },
    );
    if (!conversation) return "Conversation not found";

    const { rag, migrationStatus } = await getRagForOrganization(
      ctx,
      conversation.organizationId,
    );
    if (migrationStatus === "running") {
      return "The knowledge base is being migrated to its new embedding model. Please retry shortly.";
    }
    if (migrationStatus === "failed") {
      return "The knowledge base migration needs administrator attention. Please retry later.";
    }

    const result = await rag.search(ctx, {
      namespace: conversation.organizationId,
      query: args.query,
      limit: 5,
    });

    const context = result.text.slice(0, MAX_KNOWLEDGE_CONTEXT_CHARS);
    return context
      ? `Relevant knowledge-base context:\n\n${context}`
      : "No relevant knowledge-base entries were found.";
  },
});
