import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getRagForOrganization } from "./lib/ragProvider";
import { cloudflareFake, legacyFake, resetMigrationFakes } from "./ragMigration.testkit";
import { newT, type T } from "./finance.testkit";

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

const ORG = "org_A";
const MIN = 60_000;
const M = internal.system.ai.ragMigration;

beforeEach(() => {
  vi.useFakeTimers(); // scheduled follow-up batches never fire on their own
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  resetMigrationFakes();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const seedLegacy = (n: number) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push(legacyFake.seed(ORG, { key: `f${i}.txt`, contentHash: `h${i}`, chunkTexts: [`f${i} part a`, `f${i} part b`] }));
  }
  return ids;
};
const start = (t: T) => t.mutation(M.start, { organizationId: ORG });
const row = (t: T, id: Id<"ragMigrations">) => t.run((ctx) => ctx.db.get(id));
const step = (t: T, id: Id<"ragMigrations">) => t.action(M.runBatch, { migrationId: id });
const drain = async (t: T, id: Id<"ragMigrations">, max = 20) => {
  for (let i = 0; i < max; i++) {
    const r = await row(t, id);
    if (r!.status !== "running") return r!;
    await step(t, id);
  }
  throw new Error("migration did not settle");
};
const routing = (t: T) =>
  getRagForOrganization({ runQuery: (ref: never, args: never) => t.query(ref, args) } as never, ORG);
const claim = async (t: T, id: Id<"ragMigrations">) => {
  const c = await t.mutation(M.claimBatch, { migrationId: id });
  if (!c) throw new Error("claim refused");
  const r = (await row(t, id))!;
  return { migrationId: id, targetNamespace: r.targetNamespace!, leaseToken: c.leaseToken };
};
const targetEntries = async (t: T, id: Id<"ragMigrations">) =>
  cloudflareFake.entries((await row(t, id))!.targetNamespace);
const gate = () => {
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const hasStarted = new Promise<void>((r) => (started = r));
  return { open, release, started, hasStarted };
};

describe("upload reservations vs migration start", () => {
  it("ignores an expired reservation (older than the 15-minute TTL)", async () => {
    const t = newT();
    seedLegacy(2);
    await t.run((ctx) => ctx.db.insert("fileUploads", { organizationId: ORG, key: "stale.txt", createdAt: Date.now() - 16 * MIN }));
    expect((await start(t)).status).toBe("running");
  });

  it("is blocked by an active reservation and proceeds once it is released", async () => {
    const t = newT();
    seedLegacy(2);
    const slotId = await t.run((ctx) => ctx.db.insert("fileUploads", { organizationId: ORG, key: "live.txt", createdAt: Date.now() - MIN }));
    await expect(start(t)).rejects.toThrow(/CONFLICT/);
    await t.mutation(internal.system.fileUploads.releaseSlot, { slotId });
    expect((await start(t)).status).toBe("running");
  });

  it("only another organization's active reservation does not block", async () => {
    const t = newT();
    seedLegacy(1);
    await t.run((ctx) => ctx.db.insert("fileUploads", { organizationId: "org_B", key: "x.txt", createdAt: Date.now() }));
    expect((await start(t)).status).toBe("running");
  });
});

describe("reserveSlot enforces migration status in its own transaction", () => {
  const reserve = (t: T) => t.mutation(internal.system.fileUploads.reserveSlot, { organizationId: ORG, key: "a.txt", limit: 5 });
  const slots = (t: T) => t.run((ctx) => ctx.db.query("fileUploads").collect());
  const seedRow = (t: T, status: "running" | "failed" | "completed" | "cancelled") =>
    t.run((ctx) =>
      ctx.db.insert("ragMigrations", {
        organizationId: ORG, status, sourceNamespaceId: "s", targetNamespaceId: "d", targetNamespace: "tn",
        migratedCount: 0, expectedCount: 1, startedAt: 1, updatedAt: 1,
      }),
    );

  it.each(["running", "failed"] as const)("refuses while the migration is %s and reserves nothing", async (status) => {
    const t = newT();
    await seedRow(t, status);
    expect(await reserve(t)).toEqual({ ok: false, reason: "migration" });
    expect(await slots(t)).toHaveLength(0);
  });

  it.each(["completed", "cancelled"] as const)("allows uploads once the migration is %s", async (status) => {
    const t = newT();
    await seedRow(t, status);
    expect((await reserve(t)).ok).toBe(true);
  });

  it("upload then migration: the reservation blocks start; migration then upload: start wins and the upload is refused", async () => {
    const t = newT();
    seedLegacy(2);
    const first = await reserve(t);
    expect(first.ok).toBe(true);
    await expect(start(t)).rejects.toThrow(/CONFLICT/);
    await t.mutation(internal.system.fileUploads.releaseSlot, { slotId: (first as { slotId: Id<"fileUploads"> }).slotId });
    await start(t);
    expect(await reserve(t)).toEqual({ ok: false, reason: "migration" });
    expect(await slots(t)).toHaveLength(0);
  });
});

describe("successful migration and namespace activation", () => {
  it("copies, verifies and only then switches the organization to the Cloudflare namespace", async () => {
    const t = newT();
    const sourceIds = seedLegacy(3);
    const { migrationId } = await start(t);

    expect((await routing(t)).rag).toBe(legacyFake.rag); // not active while running
    await step(t, migrationId);
    expect((await routing(t)).rag).toBe(legacyFake.rag); // still not active mid-way

    const done = await drain(t, migrationId);
    expect(done).toMatchObject({ status: "completed", migratedCount: 3 });
    expect(done.leaseToken).toBeUndefined();

    const moved = await targetEntries(t, migrationId);
    expect(moved.map((e) => e.key).sort()).toEqual(["f0.txt", "f1.txt", "f2.txt"]);
    for (const e of moved) {
      const src = legacyFake.entries(ORG).find((s) => s.key === e.key)!;
      expect(e.contentHash).toBe(src.contentHash);
      expect(e.title).toBe(src.title);
      expect(cloudflareFake.chunksOf(e.entryId).map((c) => c.text)).toEqual(legacyFake.chunksOf(src.entryId).map((c) => c.text));
      expect(cloudflareFake.chunksOf(e.entryId).map((c) => c.metadata)).toEqual(legacyFake.chunksOf(src.entryId).map((c) => c.metadata));
    }
    expect(legacyFake.entries(ORG)).toHaveLength(3); // legacy retained for recovery
    expect(sourceIds).toHaveLength(3);

    const active = await routing(t);
    expect(active.rag).toBe(cloudflareFake.rag);
    expect(active.namespace).toBe(done.targetNamespace);
  });

  it("an empty knowledge base completes immediately in its own namespace", async () => {
    const t = newT();
    const r = await start(t);
    expect(r.status).toBe("completed");
    expect((await routing(t)).rag).toBe(cloudflareFake.rag);
  });
});

describe("integrity verification gates activation", () => {
  const prepared = async (t: T) => {
    seedLegacy(2);
    const { migrationId } = await start(t);
    const guard = await claim(t, migrationId);
    const target = (await row(t, migrationId))!.targetNamespace!;
    return { migrationId, guard, target };
  };
  const copy = (target: string, i: number, over: Record<string, unknown> = {}) =>
    cloudflareFake.seed(target, { key: `f${i}.txt`, contentHash: `h${i}`, chunkTexts: [`f${i} part a`, `f${i} part b`], ...over });

  const expectRefused = async (t: T, migrationId: Id<"ragMigrations">, pattern: RegExp) => {
    const r = (await row(t, migrationId))!;
    expect(r.status).toBe("failed");
    expect(r.lastError).toMatch(pattern);
    expect(r.completedAt).toBeUndefined();
    expect((await routing(t)).rag).toBe(legacyFake.rag);
  };

  it("refuses to activate when an entry is missing", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0);
    await t.mutation(M.complete, guard);
    await expectRefused(t, migrationId, /missing: 1/);
  });

  it("refuses when an unexpected entry exists even though the counts match", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0);
    cloudflareFake.seed(target, { key: "ghost.txt", contentHash: "hx", chunkTexts: ["ghost"] });
    await t.mutation(M.complete, guard);
    await expectRefused(t, migrationId, /unexpected: 1/);
  });

  it("refuses when an entry is duplicated", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0);
    copy(target, 0);
    copy(target, 1);
    await t.mutation(M.complete, guard);
    await expectRefused(t, migrationId, /duplicated: 1/);
  });

  it("refuses when an entry's content hash differs", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0, { contentHash: "tampered" });
    copy(target, 1);
    await t.mutation(M.complete, guard);
    await expectRefused(t, migrationId, /mismatched: 1/);
  });

  it("refuses when a title differs", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0, { title: "renamed.txt" });
    copy(target, 1);
    await t.mutation(M.complete, guard);
    await expectRefused(t, migrationId, /mismatched: 1/);
  });

  it("activates when the reconciliation is exactly clean", async () => {
    const t = newT();
    const { migrationId, guard, target } = await prepared(t);
    copy(target, 0);
    copy(target, 1);
    await t.mutation(M.complete, guard);
    expect((await row(t, migrationId))!.status).toBe("completed");
    expect((await routing(t)).rag).toBe(cloudflareFake.rag);
  });

  it("fails the migration when stored chunks do not match the source", async () => {
    const t = newT();
    seedLegacy(2);
    cloudflareFake.hooks.transformChunks = (c) => c.slice(0, -1); // lose the last chunk
    const { migrationId } = await start(t);
    const r = await drain(t, migrationId);
    expect(r.status).toBe("failed");
    expect(r.lastError).toMatch(/Chunk verification failed.*Chunk count mismatch/);
    expect((await routing(t)).rag).toBe(legacyFake.rag);
  });

  it("fails when a chunk's content is altered", async () => {
    const t = newT();
    seedLegacy(1);
    cloudflareFake.hooks.transformChunks = (c) => c.map((x, i) => (i === 0 ? { ...x, text: x.text + "!" } : x));
    const { migrationId } = await start(t);
    const r = await drain(t, migrationId);
    expect(r.status).toBe("failed");
    expect(r.lastError).toMatch(/Chunk 0 differs/);
  });

  it("repairs unexpected and duplicated target entries before verifying, then activates", async () => {
    const t = newT();
    seedLegacy(2);
    const { migrationId } = await start(t);
    const target = (await row(t, migrationId))!.targetNamespace!;
    copy(target, 1);
    copy(target, 1); // duplicate
    copy(target, 0, { contentHash: "stale" }); // stale copy of f0
    cloudflareFake.seed(target, { key: "ghost.txt", contentHash: "hx", chunkTexts: ["ghost"] });

    const r = await drain(t, migrationId);
    expect(r.status).toBe("completed");
    const keys = (await targetEntries(t, migrationId)).map((e) => `${e.key}:${e.contentHash}`).sort();
    expect(keys).toEqual(["f0.txt:h0", "f1.txt:h1"]);
  });
});

describe("retry after failure", () => {
  it("resumes after a partial failure without duplicating or recopying entries", async () => {
    const t = newT();
    seedLegacy(2);
    cloudflareFake.hooks.beforeAdd = (n) => {
      if (n === 2) throw new Error("provider down");
    };
    const { migrationId } = await start(t);
    const failed = await drain(t, migrationId);
    expect(failed).toMatchObject({ status: "failed", migratedCount: 1 });
    expect(failed.lastError).toMatch(/provider down/);
    expect((await routing(t)).rag).toBe(legacyFake.rag);

    cloudflareFake.hooks.beforeAdd = undefined;
    await t.mutation(M.retry, { migrationId });
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    expect((await targetEntries(t, migrationId)).map((e) => e.key).sort()).toEqual(["f0.txt", "f1.txt"]);
    expect(cloudflareFake.calls.add).toBe(3); // f0 once, f1 failed once then succeeded; f0 NOT re-added
  });

  it("recovers from a final-verification failure caused by a racing legacy write", async () => {
    const t = newT();
    seedLegacy(2);
    cloudflareFake.hooks.afterAdd = (n) => {
      if (n === 2) legacyFake.seed(ORG, { key: "late.txt", contentHash: "hl", chunkTexts: ["late a", "late b"] });
    };
    const { migrationId } = await start(t);
    const failed = await drain(t, migrationId);
    expect(failed.status).toBe("failed");
    expect(failed.lastError).toMatch(/missing: 1/);
    expect((await routing(t)).rag).toBe(legacyFake.rag);

    cloudflareFake.hooks.afterAdd = undefined;
    await t.mutation(M.retry, { migrationId });
    const restarted = (await row(t, migrationId))!;
    expect(restarted).toMatchObject({ status: "running", migratedCount: 0 });
    expect(restarted.cursor).toBeUndefined(); // the walk restarts from the first entry
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    const keys = (await targetEntries(t, migrationId)).map((e) => e.key).sort();
    expect(keys).toEqual(["f0.txt", "f1.txt", "late.txt"]);
    expect(cloudflareFake.calls.add).toBe(3); // earlier entries were verified, not recopied
  });

  it("prunes an entry deleted from the source mid-migration instead of failing", async () => {
    const t = newT();
    const [firstId] = seedLegacy(2);
    cloudflareFake.hooks.afterAdd = (n) => {
      if (n === 2) legacyFake.removeEntry(firstId!);
    };
    const { migrationId } = await start(t);
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    expect((await targetEntries(t, migrationId)).map((e) => e.key)).toEqual(["f1.txt"]);
  });

  it("only failed or stalled migrations can be retried", async () => {
    const t = newT();
    seedLegacy(2);
    const { migrationId } = await start(t);
    await claim(t, migrationId); // live lease: running, not stalled
    await expect(t.mutation(M.retry, { migrationId })).rejects.toThrow(/not failed/);
    vi.setSystemTime(Date.now() + 12 * MIN); // lease expired: stalled
    await t.mutation(M.retry, { migrationId });
    expect((await row(t, migrationId))!.leaseToken).toBeUndefined();
  });
});

describe("concurrent batches", () => {
  it("a second batch cannot process the entry another batch is holding", async () => {
    const t = newT();
    seedLegacy(2);
    const g = gate();
    cloudflareFake.hooks.beforeAdd = async () => {
      g.started();
      await g.open;
    };
    const { migrationId } = await start(t);

    const first = step(t, migrationId);
    await g.hasStarted; // first batch holds the lease and is mid-copy
    await step(t, migrationId); // second batch: claim refused, does nothing
    expect(cloudflareFake.calls.add).toBe(1);

    cloudflareFake.hooks.beforeAdd = undefined;
    g.release();
    await first;
    expect(await row(t, migrationId)).toMatchObject({ status: "running", migratedCount: 1 });
    expect(cloudflareFake.calls.add).toBe(1);
    const done = await drain(t, migrationId);
    expect(done.status).toBe("completed");
    expect(done.migratedCount).toBe(2);
    expect(cloudflareFake.entries(done.targetNamespace).map((e) => e.key).sort()).toEqual(["f0.txt", "f1.txt"]);
  });

  it("advance applies once; a duplicate or stale-cursor result is ignored", async () => {
    const t = newT();
    seedLegacy(3);
    const { migrationId } = await start(t);
    const guard = await claim(t, migrationId);
    const wrongCursor = await t.mutation(M.advance, { ...guard, expectedCursor: "not-the-cursor", cursor: "x", isDone: false });
    expect(wrongCursor.applied).toBe(false);
    const ok = await t.mutation(M.advance, { ...guard, expectedCursor: null, cursor: "1", isDone: false });
    expect(ok.applied).toBe(true);
    const dup = await t.mutation(M.advance, { ...guard, expectedCursor: null, cursor: "1", isDone: false });
    expect(dup.applied).toBe(false);
    expect(await row(t, migrationId)).toMatchObject({ migratedCount: 1, cursor: "1" });
  });

  it("a zombie batch whose lease expired and was superseded cannot advance, fail or complete", async () => {
    const t = newT();
    seedLegacy(2);
    const { migrationId } = await start(t);
    const zombie = await claim(t, migrationId);
    vi.setSystemTime(Date.now() + 12 * MIN);
    const live = await claim(t, migrationId);
    expect(live.leaseToken).not.toBe(zombie.leaseToken);

    expect((await t.mutation(M.advance, { ...zombie, expectedCursor: null, cursor: "1", isDone: false })).applied).toBe(false);
    await t.mutation(M.fail, { ...zombie, error: "late failure" });
    await t.mutation(M.complete, zombie);
    expect(await row(t, migrationId)).toMatchObject({ status: "running", migratedCount: 0, leaseToken: live.leaseToken });
  });
});

describe("cancellation", () => {
  it("never activates a partial migration and stops further batches", async () => {
    const t = newT();
    seedLegacy(3);
    const { migrationId } = await start(t);
    await step(t, migrationId); // 1 of 3 copied
    await t.mutation(M.cancel, { migrationId });

    await step(t, migrationId);
    await step(t, migrationId);
    const r = (await row(t, migrationId))!;
    expect(r).toMatchObject({ status: "cancelled", migratedCount: 1 });
    expect(r.completedAt).toBeUndefined();
    expect((await routing(t)).rag).toBe(legacyFake.rag);
    await expect(t.mutation(M.retry, { migrationId })).rejects.toThrow(/not failed/);
  });

  it("an in-flight batch that finishes after cancellation cannot advance or complete", async () => {
    const t = newT();
    seedLegacy(1);
    const g = gate();
    cloudflareFake.hooks.beforeAdd = async () => {
      g.started();
      await g.open;
    };
    const { migrationId } = await start(t);
    const inflight = step(t, migrationId);
    await g.hasStarted;
    await t.mutation(M.cancel, { migrationId });
    g.release();
    await inflight;

    const r = (await row(t, migrationId))!;
    expect(r.status).toBe("cancelled");
    expect(r.completedAt).toBeUndefined();
    expect((await routing(t)).rag).toBe(legacyFake.rag);
  });

  it("a fresh migration after cancellation uses a new namespace and ignores batches from the old run", async () => {
    const t = newT();
    seedLegacy(2);
    const first = await start(t);
    const oldRun = await claim(t, first.migrationId);
    await t.mutation(M.cancel, { migrationId: first.migrationId });

    vi.setSystemTime(Date.now() + 1000);
    const second = await start(t);
    const fresh = (await row(t, second.migrationId))!;
    expect(fresh.targetNamespace).not.toBe(oldRun.targetNamespace);
    expect(fresh).toMatchObject({ status: "running", migratedCount: 0 });

    expect((await t.mutation(M.advance, { ...oldRun, expectedCursor: null, cursor: "1", isDone: false })).applied).toBe(false);
    await t.mutation(M.complete, oldRun);
    expect(await row(t, second.migrationId)).toMatchObject({ status: "running", migratedCount: 0 });

    const done = await drain(t, second.migrationId);
    expect(done.status).toBe("completed");
  });
});
