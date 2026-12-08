import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { supportAgent } from "./ai/agents/supportAgent";

export const escalate = internalMutation({
  args: {
    threadId: v.string(),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_thread_id", (q) => q.eq("threadId", args.threadId))
      .unique();

    if (!conversation) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }

    await ctx.db.patch(conversation._id, { status: "escalated" });
  },
});

export const resolve = internalMutation({
  args: {
    threadId: v.string(),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_thread_id", (q) => q.eq("threadId", args.threadId))
      .unique();

    if (!conversation) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }

    await ctx.db.patch(conversation._id, { status: "resolved" });
  },
});

export const getByThreadId = internalQuery({
  args: {
    threadId: v.string(),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_thread_id", (q) => q.eq("threadId", args.threadId))
      .unique();
    
    return conversation;
  },
});


/**
 * Retrieves bounded historical context for a new message.
 * History is isolated to the exact contact session and organization.
 */
export const getRecentConversationMemory = internalQuery({
  args: {
    contactSessionId: v.id("contactSessions"),
    organizationId: v.string(),
    currentThreadId: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.contactSessionId);

    if (!session || session.organizationId !== args.organizationId) {
      return "";
    }

    const conversations = await ctx.db
      .query("conversations")
      .withIndex("by_contact_session_id", (q) =>
        q.eq("contactSessionId", args.contactSessionId),
      )
      .order("desc")
      .take(50);

    // Only completed conversations are used as historical context.
    const previousConversations = conversations
      .filter(
        (conversation) =>
          conversation.threadId !== args.currentThreadId &&
          conversation.organizationId === args.organizationId &&
          conversation.status === "resolved",
      )
      .slice(0, 5)
      .reverse();

    const excerpts = await Promise.all(
      previousConversations.map(async (conversation) => {
        const result = await supportAgent.listMessages(ctx, {
          threadId: conversation.threadId,
          paginationOpts: { numItems: 8, cursor: null },
          excludeToolMessages: true,
          statuses: ["success"],
        });

        return result.page.reverse().flatMap((message) => {
          const role = message.message?.role;
          const content = message.text?.trim();

          if (
            (role !== "user" && role !== "assistant") ||
            !content
          ) {
            return [];
          }

          return [
            `${role === "user" ? "Customer" : "Assistant"}: ${content.slice(0, 1200)}`,
          ];
        });
      }),
    );

    const lines = excerpts.flat();
    if (lines.length === 0) return "";

    // Chronological excerpts are joined oldest-to-newest; retain the newest tail.
    return lines.join("\n").slice(-6000);
  },
});
