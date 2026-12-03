import { describe, expect, it } from "vitest";
import {
  BATCH_LEASE_MS,
  canClaim,
  compareChunkTexts,
  entryIdentity,
  evaluateReconciliation,
  holdsLease,
  isCurrentCursor,
  isStalled,
  planTargetRepair,
  reconcileEntries,
  type EntryFingerprint,
} from "./ragMigrationPolicy";

const e = (key: string, contentHash: string | undefined, entryId = `id_${key}`, title = key): EntryFingerprint => ({
  entryId,
  key,
  contentHash,
  title,
});

describe("entryIdentity", () => {
  it("uses the key, falling back to a stable legacy id", () => {
    expect(entryIdentity({ key: "a.txt", entryId: "x" })).toBe("a.txt");
    expect(entryIdentity({ entryId: "x" })).toBe("legacy-entry:x");
  });
});

describe("reconcileEntries / evaluateReconciliation", () => {
  const source = [e("a", "h1"), e("b", "h2")];

  it("accepts an exact match", () => {
    const r = reconcileEntries(source, [e("a", "h1", "t1"), e("b", "h2", "t2")]);
    expect(r).toMatchObject({ missing: [], extra: [], duplicates: [], mismatched: [] });
    expect(evaluateReconciliation(r)).toEqual({ ok: true });
  });

  it("detects a missing entry", () => {
    const r = reconcileEntries(source, [e("a", "h1", "t1")]);
    expect(r.missing).toEqual(["b"]);
    expect(evaluateReconciliation(r).ok).toBe(false);
  });

  it("detects an unexpected entry even when counts match", () => {
    const r = reconcileEntries(source, [e("a", "h1", "t1"), e("ghost", "hx", "t3")]);
    expect(r.missing).toEqual(["b"]);
    expect(r.extra).toEqual(["ghost"]);
    expect(r.sourceCount).toBe(r.targetCount);
    expect(evaluateReconciliation(r).ok).toBe(false);
  });

  it("detects duplicated target entries", () => {
    const r = reconcileEntries(source, [e("a", "h1", "t1"), e("a", "h1", "t1b"), e("b", "h2", "t2")]);
    expect(r.duplicates).toEqual(["a"]);
    expect(r.mismatched).toEqual([]);
    expect(evaluateReconciliation(r).ok).toBe(false);
  });

  it("detects a content-hash or title mismatch", () => {
    expect(reconcileEntries(source, [e("a", "OTHER", "t1"), e("b", "h2", "t2")]).mismatched).toEqual(["a"]);
    expect(reconcileEntries(source, [e("a", "h1", "t1", "renamed"), e("b", "h2", "t2")]).mismatched).toEqual(["a"]);
  });

  it("does not demand a hash the source never had", () => {
    const r = reconcileEntries([e("a", undefined)], [e("a", "anything", "t1")]);
    expect(r.mismatched).toEqual([]);
  });
});

describe("planTargetRepair", () => {
  it("removes unexpected keys and all but one matching duplicate", () => {
    const source = [e("a", "h1"), e("b", "h2")];
    const target = [e("a", "h1", "t1"), e("a", "h1", "t1b"), e("b", "h2", "t2"), e("ghost", "x", "t3")];
    expect(planTargetRepair(source, target).sort()).toEqual(["t1b", "t3"]);
  });
  it("removes every copy of a duplicated key that matches nothing", () => {
    const source = [e("a", "h1")];
    const target = [e("a", "bad1", "t1"), e("a", "bad2", "t2")];
    expect(planTargetRepair(source, target).sort()).toEqual(["t1", "t2"]);
  });
  it("leaves a clean target alone", () => {
    expect(planTargetRepair([e("a", "h1")], [e("a", "h1", "t1")])).toEqual([]);
  });
});

describe("compareChunkTexts", () => {
  it("accepts identical ordered chunks", () => {
    expect(compareChunkTexts(["a", "b"], ["a", "b"])).toEqual({ ok: true });
  });
  it("rejects empty, short, reordered and altered chunks", () => {
    expect(compareChunkTexts([], []).ok).toBe(false);
    expect(compareChunkTexts(["a", "b"], ["a"]).ok).toBe(false);
    expect(compareChunkTexts(["a", "b"], ["b", "a"]).ok).toBe(false);
    expect(compareChunkTexts(["a", "b"], ["a", "B"]).ok).toBe(false);
  });
});

describe("lease and cursor rules", () => {
  const now = 1_000_000;
  const live = { status: "running", targetNamespace: "t1", leaseToken: "tok", leaseExpiresAt: now + 1000 };

  it("isCurrentCursor treats an undefined cursor as null", () => {
    expect(isCurrentCursor(undefined, null)).toBe(true);
    expect(isCurrentCursor("c1", "c1")).toBe(true);
    expect(isCurrentCursor("c1", null)).toBe(false);
    expect(isCurrentCursor(undefined, "c1")).toBe(false);
  });
  it("holdsLease requires the same run, token, status and an unexpired lease", () => {
    const claim = { targetNamespace: "t1", leaseToken: "tok" };
    expect(holdsLease(live, claim, now)).toBe(true);
    expect(holdsLease(live, { ...claim, leaseToken: "old" }, now)).toBe(false);
    expect(holdsLease(live, { ...claim, targetNamespace: "t0" }, now)).toBe(false);
    expect(holdsLease({ ...live, status: "cancelled" }, claim, now)).toBe(false);
    expect(holdsLease({ ...live, leaseExpiresAt: now - 1 }, claim, now)).toBe(false);
  });
  it("canClaim / isStalled", () => {
    expect(canClaim({ status: "running" }, now)).toBe(true);
    expect(canClaim(live, now)).toBe(false);
    expect(canClaim({ ...live, leaseExpiresAt: now - 1 }, now)).toBe(true);
    expect(canClaim({ status: "cancelled" }, now)).toBe(false);
    expect(isStalled(live, now)).toBe(false);
    expect(isStalled({ ...live, leaseExpiresAt: now - 1 }, now)).toBe(true);
    expect(isStalled({ status: "failed", leaseToken: "x", leaseExpiresAt: 0 }, now)).toBe(false);
    expect(BATCH_LEASE_MS).toBeGreaterThan(10 * 60 * 1000);
  });
});
