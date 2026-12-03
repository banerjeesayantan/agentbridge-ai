import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getRagForOrganization } from "./lib/ragProvider";
import { LEASE_MS } from "./lib/knowledgeWrites";
import { cloudflareFake, legacyFake, resetMigrationFakes } from "./ragMigration.testkit";
import { identity, newT, type T } from "./tenancy.testkit";

const extractMock = vi.hoisted(() => vi.fn());
vi.mock("./system/ai/rag", async () => {
  const { legacyFake, cloudflareFake } = await import("./ragMigration.testkit");
  return {
    default: legacyFake.rag,
    cloudflareRag: cloudflareFake.rag,
    CLOUDFLARE_EMBEDDING_MODEL: "test-model",
    CLOUDFLARE_EMBEDDING_DIMENSION: 768,
    cloudflareEmbeddingModel: {},
  };
});
vi.mock("./lib/extractTextContent", () => ({ extractTextContent: extractMock }));

const ORG = "org_A";
const MIN = 60_000;
const M = internal.system.ai.ragMigration;
const W = internal.system.fileUploads;
const admin = (t: T) => t.withIdentity(identity(ORG, "org:admin"));

beforeEach(() => {
  vi.useFakeTimers(); // scheduled follow-ups never fire on their own
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  resetMigrationFakes();
  extractMock.mockReset().mockImplementation(async (_c: unknown, a: { filename: string }) => `text of ${a.filename}`);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const seedLegacy = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    legacyFake.seed(ORG, {
      key: `f${i}.txt`,
      contentHash: `h${i}`,
      chunkTexts: [`f${i} a`, `f${i} b`, `f${i} c`],
      metadata: { uploadedBy: ORG, filename: `f${i}.txt` },
    }),
  );
const start = (t: T) => t.mutation(M.start, { organizationId: ORG });
const del = (t: T, entryId: string) => admin(t).mutation(api.private.files.deleteFile, { entryId: entryId as never });
const registry = (t: T) => t.run((ctx) => ctx.db.query("fileUploads").collect());
const deleteIntents = async (t: T) => (await registry(t)).filter((r) => r.kind === "delete");
const migrationRow = (t: T, id: Id<"ragMigrations">) => t.run((ctx) => ctx.db.get(id));
const sweep = (t: T) => t.mutation(W.sweepDeletions, { organizationId: ORG });
const reserve = (t: T, key = "a.txt") => t.mutation(W.reserveSlot, { organizationId: ORG, key, limit: 50 });
const step = (t: T, id: Id<"ragMigrations">) => t.action(M.runBatch, { migrationId: id });
const drain = async (t: T, id: Id<"ragMigrations">, max = 20) => {
  for (let i = 0; i < max; i++) {
    const r = (await migrationRow(t, id))!;
    if (r.status !== "running") return r;
    await step(t, id);
  }
  throw new Error("migration did not settle");
};
const routing = (t: T) =>
  getRagForOrganization({ runQuery: (ref: never, args: never) => t.query(ref, args) } as never, ORG);
const slotRow = (t: T, id: Id<"fileUploads">) => t.run((ctx) => ctx.db.get(id));
const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const add = (t: T, filename: string, data: ArrayBuffer) =>
  admin(t).action(api.private.files.addFile, { filename, bytes: data } as never);

describe("deletion accepted before migration start but still processing", () => {
  it("records a durable intent, because the component leaves the entry ready and partial", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);

    const entry = legacyFake.entries(ORG).find((e) => e.entryId === first)!;
    expect(entry.status).toBe("ready"); // still listed as ready...
    expect(legacyFake.chunksOf(first!)).toHaveLength(2); // ...but with a partial chunk set
    const intents = await deleteIntents(t);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ organizationId: ORG, entryId: first, rag: "legacy" });
  });

  it("writes no intent when the deletion completes inside the same transaction", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    await del(t, first!);
    expect(legacyFake.entries(ORG)).toHaveLength(1);
    expect(await deleteIntents(t)).toHaveLength(0);
  });

  it("blocks migration start until the entry is confirmed gone, then never carries it over", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);

    await expect(start(t)).rejects.toThrow(/CONFLICT/);
    expect(await t.run((ctx) => ctx.db.query("ragMigrations").collect())).toHaveLength(0);

    legacyFake.finishDeletions(); // the workpool finally completes
    const { migrationId, status } = await start(t);
    expect(status).toBe("running");
    expect(await deleteIntents(t)).toHaveLength(0); // intent cleared by confirmation

    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    const keys = cloudflareFake.entries(done.targetNamespace).map((e) => e.key);
    expect(keys).toEqual(["f1.txt"]); // the deleted file is not in the active namespace
    expect((await routing(t)).rag).toBe(cloudflareFake.rag);
  });

  it("only another organization's pending deletion does not block", async () => {
    const t = newT();
    seedLegacy(1);
    await t.run((ctx) =>
      ctx.db.insert("fileUploads", { organizationId: "org_B", key: "x", createdAt: Date.now(), kind: "delete", entryId: "other", rag: "legacy" }),
    );
    expect((await start(t)).status).toBe("running");
  });
});

describe("deletion vs migration start (race)", () => {
  it("start first: deletion is refused and the source entry is untouched", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    await start(t);
    await expect(del(t, first!)).rejects.toThrow(/SERVICE_UNAVAILABLE/);
    expect(legacyFake.entries(ORG)).toHaveLength(2);
    expect(await deleteIntents(t)).toHaveLength(0);
  });

  it("deletion first: start is refused and no migration row is created", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);
    await expect(start(t)).rejects.toThrow(/CONFLICT/);
    expect(await t.run((ctx) => ctx.db.query("ragMigrations").collect())).toHaveLength(0);
  });

  it("issued together, exactly one side wins and the outcome is consistent", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    const [d, s] = await Promise.allSettled([del(t, first!), start(t)]);
    expect([d.status, s.status].filter((x) => x === "fulfilled")).toHaveLength(1); // never both
    if (d.status === "fulfilled") {
      expect(await deleteIntents(t)).toHaveLength(1);
      expect(await t.run((ctx) => ctx.db.query("ragMigrations").collect())).toHaveLength(0);
    } else {
      expect(legacyFake.chunksOf(first!)).toHaveLength(3); // source untouched
      expect(await deleteIntents(t)).toHaveLength(0);
    }
  });
});

describe("deletion attempted while a migration needs the namespace", () => {
  it.each(["running", "failed"] as const)("is refused while the migration is %s", async (status) => {
    const t = newT();
    const [first] = seedLegacy(1);
    await t.run((ctx) =>
      ctx.db.insert("ragMigrations", {
        organizationId: ORG, status, sourceNamespaceId: "s", targetNamespaceId: "d", targetNamespace: "tn",
        migratedCount: 0, expectedCount: 1, startedAt: 1, updatedAt: 1,
      }),
    );
    await expect(del(t, first!)).rejects.toThrow(/SERVICE_UNAVAILABLE/);
    expect(legacyFake.entries(ORG)).toHaveLength(1);
  });

  it("after completion a deletion targets the Cloudflare namespace and tracks its own pending state", async () => {
    const t = newT();
    seedLegacy(2);
    const { migrationId } = await start(t);
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");

    const moved = cloudflareFake.entries(done.targetNamespace).find((e) => e.key === "f0.txt")!;
    cloudflareFake.seed(done.targetNamespace!, { key: "x", chunkTexts: ["x"] }); // unrelated entry
    cloudflareFake.hooks.deferDeletion = true;
    // metadata on the migrated entry already carries uploadedBy (copied by the migration)
    await del(t, moved.entryId);
    const intents = await deleteIntents(t);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ rag: "cloudflare", entryId: moved.entryId });
    expect(legacyFake.entries(ORG)).toHaveLength(2); // legacy retained untouched

    cloudflareFake.finishDeletions();
    await sweep(t);
    expect(await deleteIntents(t)).toHaveLength(0);
  });
});

describe("migration completion while a deletion or upload is unfinished", () => {
  it("refuses to activate while a deletion intent is unresolved, then recovers on retry without the stale entry", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    const { migrationId } = await start(t);
    // Impossible via the public paths (start/delete are mutually exclusive); simulated to prove the backstop.
    await t.run((ctx) =>
      ctx.db.insert("fileUploads", { organizationId: ORG, key: "f0.txt", createdAt: Date.now(), kind: "delete", entryId: first!, rag: "legacy" }),
    );

    const failed = await drain(t, migrationId);
    expect(failed.status).toBe("failed");
    expect(failed.lastError).toMatch(/still in progress/);
    expect(failed.completedAt).toBeUndefined();
    expect((await routing(t)).rag).toBe(legacyFake.rag); // not activated

    legacyFake.removeEntry(first!); // the deletion finally lands in the source
    await t.mutation(M.retry, { migrationId });
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    expect(await deleteIntents(t)).toHaveLength(0);
    expect(cloudflareFake.entries(done.targetNamespace).map((e) => e.key)).toEqual(["f1.txt"]); // stale f0 pruned
  });

  it("refuses to activate while an upload lease is live", async () => {
    const t = newT();
    seedLegacy(1);
    const { migrationId } = await start(t);
    await t.run((ctx) =>
      ctx.db.insert("fileUploads", { organizationId: ORG, key: "u.txt", createdAt: Date.now(), kind: "upload", leaseExpiresAt: Date.now() + MIN }),
    );
    const failed = await drain(t, migrationId);
    expect(failed.status).toBe("failed");
    expect((await routing(t)).rag).toBe(legacyFake.rag);
  });
});

describe("concurrent upload and deletion", () => {
  it("both are accepted; migration stays blocked until BOTH are finished", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    const [r, d] = await Promise.all([reserve(t), del(t, first!)]);
    expect(r.ok).toBe(true);
    expect(d).toBeNull();
    const slotId = (r as { slotId: Id<"fileUploads"> }).slotId;

    await expect(start(t)).rejects.toThrow(/CONFLICT/); // upload + deletion

    await t.mutation(W.releaseSlot, { slotId });
    await expect(start(t)).rejects.toThrow(/pending file deletion/); // deletion alone still blocks

    legacyFake.finishDeletions();
    expect((await start(t)).status).toBe("running");
  });
});

describe("upload lease expiry, renewal and abandoned-reservation recovery", () => {
  const live = (t: T, id: Id<"fileUploads">) => slotRow(t, id);

  it("an un-renewed reservation expires and stops blocking migration", async () => {
    const t = newT();
    seedLegacy(1);
    await reserve(t);
    vi.setSystemTime(Date.now() + LEASE_MS + MIN);
    expect((await start(t)).status).toBe("running");
  });

  it("a renewed lease keeps blocking past the original expiry", async () => {
    const t = newT();
    seedLegacy(1);
    const slot = (await reserve(t)) as { ok: true; slotId: Id<"fileUploads"> };
    vi.setSystemTime(Date.now() + 14 * MIN);
    expect(await t.mutation(W.renewSlot, { slotId: slot.slotId, expectedNamespace: ORG, expectedProvider: "legacy" })).toEqual({ ok: true });
    vi.setSystemTime(Date.now() + 14 * MIN); // 28 min after reservation: past the ORIGINAL lease
    await expect(start(t)).rejects.toThrow(/CONFLICT/);
    await t.mutation(W.releaseSlot, { slotId: slot.slotId });
    expect((await start(t)).status).toBe("running");
  });

  it("renewal is refused once a migration is running, routing changed, or the reservation is gone", async () => {
    const t = newT();
    seedLegacy(1);
    const slot = (await reserve(t)) as { ok: true; slotId: Id<"fileUploads"> };
    const renew = (over: Record<string, unknown> = {}) =>
      t.mutation(W.renewSlot, { slotId: slot.slotId, expectedNamespace: ORG, expectedProvider: "legacy", ...over } as never);
    expect(await renew({ expectedNamespace: "somewhere_else" })).toEqual({ ok: false, reason: "rerouted" });
    expect(await renew({ expectedProvider: "cloudflare" })).toEqual({ ok: false, reason: "rerouted" });

    vi.setSystemTime(Date.now() + LEASE_MS + MIN); // lease lapses, migration takes over
    await start(t);
    expect(await renew()).toEqual({ ok: false, reason: "migration" });

    await t.mutation(W.releaseSlot, { slotId: slot.slotId });
    expect(await renew()).toEqual({ ok: false, reason: "lost" });
  });

  it("an upload whose lease lapsed while it was processing aborts instead of writing to the old namespace", async () => {
    const t = newT();
    seedLegacy(1);
    let startedMigration: Id<"ragMigrations"> | undefined;
    extractMock.mockImplementation(async () => {
      // Extraction is "slow": the lease lapses, so migration is allowed to start.
      vi.setSystemTime(Date.now() + LEASE_MS + MIN);
      startedMigration = (await start(t)).migrationId;
      return "late text";
    });

    await expect(add(t, "late.txt", enc("late"))).rejects.toThrow(/SERVICE_UNAVAILABLE/);
    expect(legacyFake.entries(ORG).map((e) => e.key)).toEqual(["f0.txt"]); // nothing written to the old namespace
    expect(await registry(t)).toHaveLength(0); // slot released
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toHaveLength(0); // blob cleaned up
    expect((await migrationRow(t, startedMigration!))!.status).toBe("running"); // migration unaffected
  });

  it("a normal upload renews its lease, writes, and releases the slot", async () => {
    const t = newT();
    await add(t, "ok.txt", enc("fine"));
    expect(legacyFake.entries(ORG).map((e) => e.key)).toEqual(["ok.txt"]);
    expect(await registry(t)).toHaveLength(0);
  });

  it("the purge removes abandoned reservations, keeps live leases, and NEVER age-purges deletion intents", async () => {
    const t = newT();
    const now = Date.now();
    const ids = await t.run(async (ctx) => ({
      abandoned: await ctx.db.insert("fileUploads", { organizationId: ORG, key: "a", createdAt: now, kind: "upload", leaseExpiresAt: now + LEASE_MS }),
      legacyRow: await ctx.db.insert("fileUploads", { organizationId: ORG, key: "old-format", createdAt: now }), // pre-lease rows
      liveLong: await ctx.db.insert("fileUploads", { organizationId: ORG, key: "live", createdAt: now, kind: "upload", leaseExpiresAt: now + 5 * 60 * MIN }),
      intent: await ctx.db.insert("fileUploads", { organizationId: ORG, key: "d", createdAt: now, kind: "delete", entryId: "e1", rag: "legacy" }),
    }));
    vi.setSystemTime(now + 2 * 60 * MIN); // two hours later
    await t.mutation(internal.system.maintenance.purgeEphemeral, {});
    expect(await slotRow(t, ids.abandoned)).toBeNull();
    expect(await slotRow(t, ids.legacyRow)).toBeNull();
    expect(await live(t, ids.liveLong)).not.toBeNull();
    expect(await live(t, ids.intent)).not.toBeNull();
  });
});

describe("delayed or failed deletion processing is recovered", () => {
  it("the sweeper re-drives a stalled deletion after the delay, and clears the intent once confirmed", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);
    expect(legacyFake.calls.deleteAsync).toBe(1);

    expect(await sweep(t)).toEqual({ pending: 1 }); // too early: not re-driven yet
    expect(legacyFake.calls.deleteAsync).toBe(1);

    vi.setSystemTime(Date.now() + 61_000);
    legacyFake.hooks.deferDeletion = false; // the retried deletion now completes
    expect(await sweep(t)).toEqual({ pending: 0 });
    expect(legacyFake.calls.deleteAsync).toBe(2);
    expect(legacyFake.entries(ORG).map((e) => e.entryId)).not.toContain(first);
    expect(await deleteIntents(t)).toHaveLength(0);
  });

  it("start itself re-drives a stalled deletion rather than waiting forever", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);
    vi.setSystemTime(Date.now() + 61_000);
    legacyFake.hooks.deferDeletion = false;
    expect((await start(t)).status).toBe("running");
    expect(legacyFake.entries(ORG).map((e) => e.key)).toEqual(["f1.txt"]);
  });

  it("a deletion that keeps stalling stays blocking, and stops being re-driven after its budget", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("fileUploads").collect())[0]!;
      await ctx.db.patch(row._id, { attempts: 30 });
    });
    vi.setSystemTime(Date.now() + 10 * MIN);
    const before = legacyFake.calls.deleteAsync;
    expect(await sweep(t)).toEqual({ pending: 1 });
    expect(legacyFake.calls.deleteAsync).toBe(before); // budget spent: no more re-drives
    await expect(start(t)).rejects.toThrow(/pending file deletion/); // still safely blocked
  });

  it("an intent whose entry vanished is cleared without calling the component (which rejects missing entries)", async () => {
    const t = newT();
    const [first] = seedLegacy(2);
    legacyFake.hooks.deferDeletion = true;
    await del(t, first!);
    legacyFake.finishDeletions();
    vi.setSystemTime(Date.now() + 61_000);
    await sweep(t);
    expect(legacyFake.calls.deleteAsync).toBe(1);
    expect(await deleteIntents(t)).toHaveLength(0);
  });
});
