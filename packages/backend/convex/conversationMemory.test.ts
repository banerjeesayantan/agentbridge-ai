import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import { newT, type T } from "./finance.testkit";

type TestMessage = {
  message?: { role?: string };
  text?: string;
};

const { listMessagesMock } = vi.hoisted(() => ({
  listMessagesMock: vi.fn<
    (
      ctx: unknown,
      args: { threadId: string },
    ) => Promise<{ page: TestMessage[] }>
  >(),
}));

vi.mock("./system/ai/agents/supportAgent", () => ({
  supportAgent: { listMessages: listMessagesMock },
}));

const createSession = (t: T, organizationId: string) =>
  t.run((ctx) =>
    ctx.db.insert("contactSessions", {
      name: "Visitor",
      email: "visitor@example.com",
      organizationId,
      expiresAt: Date.now() + 60_000,
    }),
  );

const createConversation = (
  t: T,
  contactSessionId: Awaited<ReturnType<typeof createSession>>,
  organizationId: string,
  threadId: string,
  status: "unresolved" | "escalated" | "resolved",
) =>
  t.run((ctx) =>
    ctx.db.insert("conversations", {
      contactSessionId,
      organizationId,
      threadId,
      status,
    }),
  );

const retrieveMemory = (
  t: T,
  contactSessionId: Awaited<ReturnType<typeof createSession>>,
  organizationId: string,
  currentThreadId = "current",
) =>
  t.query(internal.system.conversations.getRecentConversationMemory, {
    contactSessionId,
    organizationId,
    currentThreadId,
  });

beforeEach(() => {
  listMessagesMock.mockReset();
  listMessagesMock.mockImplementation(async (_ctx, { threadId }) => ({
    page: [
      {
        message: { role: "user" },
        text: `message from ${threadId}`,
      },
    ],
  }));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("getRecentConversationMemory", () => {
  it("only retrieves resolved history from the exact contact session and organization", async () => {
    const t = newT();
    const sessionA = await createSession(t, "org_A");
    const anotherSessionA = await createSession(t, "org_A");
    const sessionB = await createSession(t, "org_B");

    await createConversation(t, sessionA, "org_A", "same-session", "resolved");
    await createConversation(t, anotherSessionA, "org_A", "other-session", "resolved");
    await createConversation(t, sessionB, "org_B", "other-org", "resolved");

    await createConversation(t, sessionA, "org_A", "unresolved", "unresolved");
    await createConversation(t, sessionA, "org_A", "escalated", "escalated");
    await createConversation(t, sessionA, "org_A", "current", "resolved");

    const result = await retrieveMemory(t, sessionA, "org_A");

    expect(result).toContain("message from same-session");
    expect(result).not.toContain("other-session");
    expect(result).not.toContain("other-org");
    expect(result).not.toContain("unresolved");
    expect(result).not.toContain("escalated");
    expect(result).not.toContain("message from current");
    expect(listMessagesMock).toHaveBeenCalledTimes(1);
  });

  it("returns no history when the supplied organization does not own the session", async () => {
    const t = newT();
    const sessionA = await createSession(t, "org_A");

    await createConversation(t, sessionA, "org_A", "private-thread", "resolved");

    const result = await retrieveMemory(t, sessionA, "org_B");

    expect(result).toBe("");
    expect(listMessagesMock).not.toHaveBeenCalled();
  });

  it("limits retrieval to the five most recent resolved conversations in chronological order", async () => {
    const t = newT();
    const sessionA = await createSession(t, "org_A");

    for (let i = 0; i < 6; i++) {
      await createConversation(
        t,
        sessionA,
        "org_A",
        `thread-${i}`,
        "resolved",
      );
    }

    const result = await retrieveMemory(t, sessionA, "org_A");

    expect(result).not.toContain("thread-0");
    expect(result).toContain("thread-1");
    expect(result).toContain("thread-5");
    expect(result.indexOf("thread-1")).toBeLessThan(
      result.indexOf("thread-5"),
    );
    expect(listMessagesMock).toHaveBeenCalledTimes(5);
  });

  it("returns an empty string when the contact session no longer exists", async () => {
    const t = newT();
    const deletedSessionId = await createSession(t, "org_A");

    await t.run((ctx) => ctx.db.delete(deletedSessionId));

    const result = await retrieveMemory(t, deletedSessionId, "org_A");

    expect(result).toBe("");
    expect(listMessagesMock).not.toHaveBeenCalled();
  });

  it("includes only user and assistant text and bounds each excerpt", async () => {
    const t = newT();
    const sessionA = await createSession(t, "org_A");

    await createConversation(t, sessionA, "org_A", "history", "resolved");

    listMessagesMock.mockResolvedValue({
      page: [
        { message: { role: "tool" }, text: "tool output must not appear" },
        { message: { role: "user" }, text: "  customer question  " },
        { message: { role: "assistant" }, text: "assistant answer" },
        { message: { role: "system" }, text: "system content must not appear" },
        { message: { role: "user" }, text: ` ${"x".repeat(1300)} ` },
      ],
    });

    const result = await retrieveMemory(t, sessionA, "org_A");

    expect(result).toContain("Customer: customer question");
    expect(result).toContain("Assistant: assistant answer");
    expect(result).not.toContain("tool output must not appear");
    expect(result).not.toContain("system content must not appear");
    expect(result).toContain("x".repeat(1200));
    expect(result).not.toContain("x".repeat(1201));
  });
});

