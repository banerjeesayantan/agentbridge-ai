import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { seed } from "./finance.testkit";
import { modules } from "./test.setup";
import { identity, newT, seedTenancy, type T } from "./tenancy.testkit";

vi.mock("./system/ai/rag", async () => {
  const { fakeRag } = await import("./test.mocks");
  return { default: fakeRag, cloudflareRag: fakeRag };
});

// These tests exercise authorization and session scoping, not Agent component storage.
// Stub message listing so convex-test does not need a registered agent component.
vi.mock("./system/ai/agents/supportAgent", () => ({
  supportAgent: {
    listMessages: vi.fn(async () => ({ page: [], isDone: true, continueCursor: "" })),
  },
}));

beforeEach(() => {
  vi.useFakeTimers(); // the scheduled secret write (AWS) must never actually run
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const scheduled = (t: T) => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
const validValue = { publicApiKey: "pub_key_123", privateApiKey: "priv_key_456" };
const upsert = (t: T, id: ReturnType<typeof identity> | null, value: unknown = validValue) =>
  (id ? t.withIdentity(id) : t).mutation(api.private.secrets.upsert, { service: "vapi", value } as never);

describe("private.voiceBilling.createCreditCheckout", () => {
  it("requires a voice-enabled paid plan and rejects free organizations", async () => {
    const t = newT();
    await seed(t);
    await expect(
      t.withIdentity(identity("org_F", "org:member")).action(
        api.private.voiceBilling.createCreditCheckout,
        { amountCents: 1_000 },
      ),
    ).rejects.toThrow(/FORBIDDEN/);
  });

  it("rejects amounts outside the server-side USD limits before contacting Polar", async () => {
    const t = newT();
    await seed(t);
    await expect(
      t.withIdentity(identity("org_A", "org:member")).action(
        api.private.voiceBilling.createCreditCheckout,
        { amountCents: 100 },
      ),
    ).rejects.toThrow(/BAD_REQUEST/);
  });
});

describe("private.secrets.upsert (Vapi credentials)", () => {
  it("lets an organization ADMIN with voice entitlement store credentials for ITS OWN org", async () => {
    const t = newT();
    await seed(t); // org_A is on a paid (voice) plan
    await upsert(t, identity("org_A", "org:admin"));
    const jobs = await scheduled(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.args[0]).toMatchObject({
      organizationId: "org_A",
      service: "vapi",
      value: validValue,
    });
  });

  it("refuses a plain MEMBER (previously any member could overwrite the org's credentials)", async () => {
    const t = newT();
    await seed(t);
    await expect(upsert(t, identity("org_A", "org:member"))).rejects.toThrow(/FORBIDDEN/);
    await expect(upsert(t, identity("org_A", null))).rejects.toThrow(/FORBIDDEN/); // no role claim => member
    expect(await scheduled(t)).toHaveLength(0);
  });

  it("refuses unauthenticated callers and identities without an organization", async () => {
    const t = newT();
    await seed(t);
    await expect(upsert(t, null)).rejects.toThrow(/UNAUTHORIZED/);
    await expect(upsert(t, identity(undefined, "org:admin"))).rejects.toThrow(/UNAUTHORIZED/);
    expect(await scheduled(t)).toHaveLength(0);
  });

  it("still enforces the plan: an admin on the Free plan gets PLAN_REQUIRED", async () => {
    const t = newT();
    await seed(t); // org_F has no subscription
    await expect(upsert(t, identity("org_F", "org:admin"))).rejects.toThrow(/PLAN_REQUIRED/);
    expect(await scheduled(t)).toHaveLength(0);
  });

  it("derives the organization from the verified identity, never from the payload", async () => {
    const t = newT();
    await seed(t);
    await upsert(t, identity("org_A", "org:admin"), { ...validValue, organizationId: "org_B" }).catch(() => {});
    const jobs = await scheduled(t);
    // Extra fields are rejected by the validator; nothing may ever be written for org_B.
    expect(jobs.every((j) => (j.args[0] as { organizationId: string }).organizationId === "org_A")).toBe(true);
  });

  it.each([
    ["missing private key", { publicApiKey: "p" }],
    ["non-string key", { publicApiKey: "p", privateApiKey: 123 }],
    ["unexpected extra field", { ...validValue, extra: "x" }],
    ["arbitrary JSON", { anything: { nested: true } }],
    ["not an object", "just-a-string"],
    ["blank key", { publicApiKey: "   ", privateApiKey: "k" }],
    ["oversized key", { publicApiKey: "p", privateApiKey: "x".repeat(257) }],
  ])("rejects an invalid payload (%s) without scheduling anything", async (_label, value) => {
    const t = newT();
    await seed(t);
    await expect(upsert(t, identity("org_A", "org:admin"), value)).rejects.toThrow();
    expect(await scheduled(t)).toHaveLength(0);
  });

  it("trims whitespace before storing", async () => {
    const t = newT();
    await seed(t);
    await upsert(t, identity("org_A", "org:admin"), { publicApiKey: "  pub  ", privateApiKey: " priv " });
    expect((await scheduled(t))[0]!.args[0]).toMatchObject({ value: { publicApiKey: "pub", privateApiKey: "priv" } });
  });
});

/**
 * The complete set of Convex functions callable from the internet. Convex
 * exposes every non-internal function, so this list IS the attack surface.
 * A new public function must be added here deliberately, together with
 * a reviewed authorization story (staff: identity/role; visitor: contact
 * session; platform: platform admin).
 */
const EXPECTED_PUBLIC_FUNCTIONS = [
  // staff (Clerk identity + organization; mutations of sensitive data require admin)
  "private/billing:createCheckout",
  "private/billing:createPortalSession",
  "private/billing:getCatalog",
  "private/contactSessions:getOneByConversationId",
  "private/conversations:getMany",
  "private/conversations:getOne",
  "private/conversations:updateStatus",
  "private/feedback:exportAll",
  "private/feedback:summary",
  "private/files:addFile",
  "private/files:deleteFile",
  "private/files:getDownloadUrl",
  "private/files:list",
  "private/messages:create",
  "private/messages:enhanceResponse",
  "private/messages:getMany",
  "private/plugins:getOne",
  "private/plugins:remove",
  "private/ragMigration:cancel",
  "private/ragMigration:retry",
  "private/ragMigration:start",
  "private/ragMigration:status",
  "private/ragMigration:testCloudflareEmbeddings",
  "private/secrets:upsert",
  "private/usage:summary",
  "private/vapi:getAssistants",
  "private/vapi:getPhoneNumbers",
  "private/voiceBilling:summary",
  "private/voiceBilling:createCreditCheckout",
  "private/voiceTrials:status",
  "private/widgetSettings:getOne",
  "private/widgetSettings:upsert",
  // platform administrators only (requirePlatformAdmin)
  "private/voiceAdmin:amIAdmin",
  "private/voiceAdmin:overview",
  "private/voiceAdmin:reconcileCallCost",
  "private/voiceAdmin:registerManagedAssistant",
  "private/voiceAdmin:restoreOrganizationVoice",
  "private/voiceAdmin:setProviderAccount",
  "private/voiceAdmin:setRevenueAllocation",
  "private/voiceAdmin:suspendOrganizationVoice",
  // anonymous website visitors (installation token / contact session / origin checks)
  "public/contactSessions:create",
  "public/contactSessions:validate",
  "public/conversations:create",
  "public/conversations:getMany",
  "public/conversations:getOne",
  "public/feedback:getForConversation",
  "public/feedback:submit",
  "public/messages:create",
  "public/messages:getMany",
  "public/organizations:validate",
  "public/voicePaid:authorizeCall",
  "public/voicePaid:reportCallStarted",
  "public/voiceTrials:authorize",
  "public/widgetSettings:getByOrganizationId",
  // authenticated organization admins only (requireRole(ctx, "admin"))
  "public/widgetSettings:getPreviewToken",
].sort();

describe("public API surface", () => {
  it("exposes exactly the reviewed set of public Convex functions", async () => {
    const found: string[] = [];
    for (const [path, load] of Object.entries(modules)) {
      if (/(_generated|\.test\.|testkit|test\.mocks|test\.setup|convex\.config)/.test(path)) continue;
      const mod = (await load()) as Record<string, unknown>;
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn === "function" && (fn as { isPublic?: boolean }).isPublic === true) {
          found.push(`${path.replace(/^\.\//, "").replace(/\.ts$/, "")}:${name}`);
        }
      }
    }
    expect(found.sort()).toEqual(EXPECTED_PUBLIC_FUNCTIONS);
  });

  it("scaffold leftovers are not public (users.getMany listed every tenant's rows to any signed-in user)", async () => {
    const mod = (await modules["./users.ts"]!()) as { getMany: { isPublic?: boolean; isInternal?: boolean } };
    expect(mod.getMany.isInternal).toBe(true);
    expect(mod.getMany.isPublic).not.toBe(true);
  });
});


describe("organization and visitor-session isolation", () => {
  it("prevents staff from reading or changing another organization's conversation", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    const orgAStaff = t.withIdentity(identity("org_A", "org:member"));

    await expect(
      orgAStaff.query(api.private.conversations.getOne, { conversationId: data.cB }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    await expect(
      orgAStaff.mutation(api.private.conversations.updateStatus, {
        conversationId: data.cB,
        status: "resolved",
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    const unchanged = await t.run((ctx) => ctx.db.get(data.cB));
    expect(unchanged?.status).toBe("unresolved");
  });

  it("prevents a visitor session from reading another session's conversation", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    await expect(
      t.query(api.public.conversations.getOne, {
        conversationId: data.cB,
        contactSessionId: data.sA,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("prevents a visitor session from creating a conversation for another organization", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    await expect(
      t.mutation(api.public.conversations.create, {
        organizationId: "org_B",
        contactSessionId: data.sA,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    const conversations = await t.run((ctx) => ctx.db.query("conversations").collect());
    expect(conversations).toHaveLength(2);
    expect(conversations.every((conversation) => conversation.organizationId !== "org_B" || conversation.contactSessionId === data.sB)).toBe(true);
  });


  it("lists only conversations owned by the supplied visitor session", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    // Another visitor in the same organization must not see this conversation.
    await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: "org_A",
        contactSessionId: data.sA2,
        threadId: "thread_A2",
        status: "unresolved",
      }),
    );

    const result = await t.query(api.public.conversations.getMany, {
      contactSessionId: data.sA,
      paginationOpts: { numItems: 20, cursor: null },
    });

    expect(result.page.map((conversation) => conversation._id)).toEqual([data.cA]);
  });

  it("rejects expired visitor sessions when listing conversations", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    await expect(
      t.query(api.public.conversations.getMany, {
        contactSessionId: data.sAExpired,
        paginationOpts: { numItems: 20, cursor: null },
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("rejects expired visitor sessions when reading a conversation", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    await expect(
      t.query(api.public.conversations.getOne, {
        conversationId: data.cA,
        contactSessionId: data.sAExpired,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("rejects expired visitor sessions before creating conversations", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    await expect(
      t.mutation(api.public.conversations.create, {
        organizationId: "org_A",
        contactSessionId: data.sAExpired,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    const conversations = await t.run((ctx) => ctx.db.query("conversations").collect());
    expect(conversations).toHaveLength(2);
  });

  it("allows a visitor and staff member to access their own organization's conversation", async () => {
    const t = newT();
    const data = await seedTenancy(t);

    const visitorView = await t.query(api.public.conversations.getOne, {
      conversationId: data.cA,
      contactSessionId: data.sA,
    });
    expect(visitorView.threadId).toBe(data.threadA);

    const staffView = await t.withIdentity(identity("org_A", "org:member")).query(
      api.private.conversations.getOne,
      { conversationId: data.cA },
    );
    expect(staffView.organizationId).toBe("org_A");
    expect(staffView.contactSession.organizationId).toBe("org_A");
  });

  it("revokes existing visitor sessions when their widget origin is removed", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    await t.run(async (ctx) => {
      const settings = await ctx.db.query("widgetSettings")
        .withIndex("by_organization_id", (q) => q.eq("organizationId", "org_A"))
        .unique();
      if (!settings) throw new Error("Missing widget settings fixture");
      await ctx.db.patch(settings._id, { allowedOrigins: [] });
    });

    await expect(
      t.query(api.public.conversations.getMany, {
        contactSessionId: data.sA,
        paginationOpts: { numItems: 20, cursor: null },
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    await expect(
      t.query(api.public.messages.getMany, {
        threadId: data.threadA,
        contactSessionId: data.sA,
        paginationOpts: { numItems: 20, cursor: null },
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);

    await expect(
      t.query(api.public.feedback.getForConversation, {
        conversationId: data.cA,
        contactSessionId: data.sA,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("revokes visitor sessions when their organization is deleted", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    await t.run(async (ctx) => {
      const organization = await ctx.db.query("organizations")
        .withIndex("by_clerk_org_id", (q) => q.eq("clerkOrgId", "org_A"))
        .unique();
      if (!organization) throw new Error("Missing organization fixture");
      await ctx.db.patch(organization._id, { status: "deleted" });
    });

    await expect(
      t.mutation(api.public.conversations.create, {
        organizationId: "org_A",
        contactSessionId: data.sA,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("keeps authenticated Playground preview sessions scoped to active organizations", async () => {
    const t = newT();
    await seedTenancy(t);
    const previewSession = await t.run((ctx) =>
      ctx.db.insert("contactSessions", {
        name: "Preview",
        email: "preview@org_A.test",
        organizationId: "org_A",
        installationOrigin: "https://preview.example.test",
        preview: true,
        expiresAt: Date.now() + 60_000,
      }),
    );
    const previewConversation = await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: "org_A",
        contactSessionId: previewSession,
        threadId: "thread_preview",
        status: "unresolved",
      }),
    );

    const view = await t.query(api.public.conversations.getOne, {
      conversationId: previewConversation,
      contactSessionId: previewSession,
    });
    expect(view.threadId).toBe("thread_preview");
  });
  it("accepts snake_case Clerk organization claims across staff read paths", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    const staff = t.withIdentity({
      subject: "user_snake",
      issuer: "https://clerk.test",
      org_id: "org_A",
      org_role: "org:member",
    } as never);

    const conversations = await staff.query(api.private.conversations.getMany, {
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(conversations.page.map((item) => item._id)).toContain(data.cA);

    const messages = await staff.query(api.private.messages.getMany, {
      threadId: data.threadA,
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(messages.page).toEqual([]);

    const settings = await staff.query(api.private.widgetSettings.getOne, {});
    expect(settings?.organizationId).toBe("org_A");

    const plugin = await staff.query(api.private.plugins.getOne, { service: "vapi" });
    expect(plugin).toBeNull();

    const trial = await staff.query(api.private.voiceTrials.status, {});
    expect(trial.trialUsed).toBe(false);

    const feedback = await staff.query(api.private.feedback.summary, {});
    expect(feedback.total).toBe(0);
  });

  it("does not expose a contact session linked to a conversation from another organization", async () => {
    const t = newT();
    const data = await seedTenancy(t);
    const mismatchedConversation = await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: "org_A",
        contactSessionId: data.sB,
        threadId: "thread_mismatched_session",
        status: "unresolved",
      }),
    );
    const staff = t.withIdentity(identity("org_A", "org:member"));

    await expect(
      staff.query(api.private.conversations.getOne, {
        conversationId: mismatchedConversation,
      }),
    ).rejects.toThrow(/NOT_FOUND/);

    await expect(
      staff.query(api.private.contactSessions.getOneByConversationId, {
        conversationId: mismatchedConversation,
      }),
    ).rejects.toThrow(/NOT_FOUND/);

    const list = await staff.query(api.private.conversations.getMany, {
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(list.page.map((item) => item._id)).not.toContain(mismatchedConversation);
  });

});
