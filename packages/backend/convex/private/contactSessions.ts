import { ConvexError, v } from "convex/values";
import { requireOrg } from "../lib/auth";
import { query } from "../_generated/server";

export const getOneByConversationId = query({
  args: {
    conversationId: v.id("conversations"),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireOrg(ctx);

    const conversation = await ctx.db.get(args.conversationId);

    if (!conversation) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }

    if (conversation.organizationId !== orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid organization id",
      });
    }

    const contactSession = await ctx.db.get(conversation.contactSessionId);
    if (!contactSession || contactSession.organizationId !== orgId) {
      throw new ConvexError({ code: "NOT_FOUND", message: "Contact Session not found" });
    }

    return contactSession;
  },
});
