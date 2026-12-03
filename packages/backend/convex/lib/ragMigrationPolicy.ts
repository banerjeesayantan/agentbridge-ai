/**
 * Pure policy for the per-organization Cloudflare RAG migration.
 * Free of Convex imports so every rule is unit-testable.
 */

/** Lease a batch holds on a migration. A crashed holder is superseded after this. */
export const BATCH_LEASE_MS = 11 * 60 * 1000;
/** Hard ceiling on entries per migration (matches the guard in `start`). */
export const MAX_MIGRATION_ENTRIES = 1000;

/** Stable identifier of an entry across namespaces. */
export function entryIdentity(entry: { key?: string; entryId: string }): string {
  return entry.key ?? `legacy-entry:${entry.entryId}`;
}

export type EntryFingerprint = {
  entryId: string;
  key?: string;
  contentHash?: string;
  title?: string;
};

export type Reconciliation = {
  /** Identities present in the source but absent from the target. */
  missing: string[];
  /** Identities present in the target but not in the source. */
  extra: string[];
  /** Identities that appear more than once among the target's ready entries. */
  duplicates: string[];
  /** Identities present in both whose content hash or title differ. */
  mismatched: string[];
  sourceCount: number;
  targetCount: number;
};

export function reconcileEntries(
  source: EntryFingerprint[],
  target: EntryFingerprint[],
): Reconciliation {
  const sourceByKey = new Map<string, EntryFingerprint>();
  for (const e of source) sourceByKey.set(entryIdentity(e), e);

  const targetByKey = new Map<string, EntryFingerprint[]>();
  for (const e of target) {
    const k = entryIdentity(e);
    targetByKey.set(k, [...(targetByKey.get(k) ?? []), e]);
  }

  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const [k, s] of sourceByKey) {
    const t = targetByKey.get(k);
    if (!t) {
      missing.push(k);
      continue;
    }
    // A duplicated key is reported under `duplicates`, not as a mismatch.
    if (t.length === 1) {
      const only = t[0]!;
      const hashDiffers = s.contentHash !== undefined && s.contentHash !== only.contentHash;
      const titleDiffers = (s.title ?? undefined) !== (only.title ?? undefined);
      if (hashDiffers || titleDiffers) mismatched.push(k);
    }
  }
  const extra = [...targetByKey.keys()].filter((k) => !sourceByKey.has(k));
  const duplicates = [...targetByKey.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([k]) => k);

  return {
    missing,
    extra,
    duplicates,
    mismatched,
    sourceCount: sourceByKey.size,
    targetCount: target.length,
  };
}

export type CompletionCheck = { ok: true } | { ok: false; error: string };

/** Activation is allowed only when the reconciliation is completely clean. */
export function evaluateReconciliation(r: Reconciliation): CompletionCheck {
  if (
    r.missing.length === 0 &&
    r.extra.length === 0 &&
    r.duplicates.length === 0 &&
    r.mismatched.length === 0 &&
    r.sourceCount === r.targetCount
  ) {
    return { ok: true };
  }
  const part = (label: string, list: string[]) =>
    list.length ? ` ${label}: ${list.length}.` : "";
  return {
    ok: false,
    error:
      `Migration verification failed (source ${r.sourceCount}, target ${r.targetCount}).` +
      part("missing", r.missing) +
      part("unexpected", r.extra) +
      part("duplicated", r.duplicates) +
      part("mismatched", r.mismatched) +
      " The organization was not switched; retry the migration.",
  };
}

/**
 * Which target entries a retry may delete to converge. The target namespace is
 * private to the migration and never active before completion, so removing
 * entries that should not exist there is safe: unexpected keys, and every copy
 * of a duplicated key except one whose hash matches the source.
 */
export function planTargetRepair(
  source: EntryFingerprint[],
  target: EntryFingerprint[],
): string[] {
  const sourceByKey = new Map(source.map((e) => [entryIdentity(e), e]));
  const byKey = new Map<string, EntryFingerprint[]>();
  for (const e of target) {
    const k = entryIdentity(e);
    byKey.set(k, [...(byKey.get(k) ?? []), e]);
  }
  const doomed: string[] = [];
  for (const [k, list] of byKey) {
    const s = sourceByKey.get(k);
    if (!s) {
      doomed.push(...list.map((e) => e.entryId));
      continue;
    }
    if (list.length > 1) {
      const keep = list.find(
        (e) => s.contentHash !== undefined && e.contentHash === s.contentHash,
      );
      doomed.push(...list.filter((e) => e !== keep).map((e) => e.entryId));
    }
  }
  return doomed;
}

export type ChunkCheck = { ok: true } | { ok: false; error: string };

/** Compare two ordered chunk-text sequences (count, order and content). */
export function compareChunkTexts(source: string[], target: string[]): ChunkCheck {
  if (source.length === 0) {
    return { ok: false, error: "The legacy entry contained no readable chunks." };
  }
  if (source.length !== target.length) {
    return {
      ok: false,
      error: `Chunk count mismatch (source ${source.length}, target ${target.length}).`,
    };
  }
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== target[i]) {
      return { ok: false, error: `Chunk ${i} differs between source and target.` };
    }
  }
  return { ok: true };
}

/** Does a stored cursor equal the cursor a batch was computed from? */
export function isCurrentCursor(stored: string | undefined, expected: string | null): boolean {
  return (stored ?? null) === expected;
}

type RunState = {
  status: string;
  targetNamespace?: string;
  cursor?: string;
  leaseToken?: string;
  leaseExpiresAt?: number;
};

/**
 * A batch may act on a migration only while it is the same run (target
 * namespace), still running, and holding the live lease. This rejects zombie
 * batches from an older run, a cancelled run, or a superseded lease.
 */
export function holdsLease(m: RunState, claim: { targetNamespace: string; leaseToken: string }, now: number): boolean {
  return (
    m.status === "running" &&
    m.targetNamespace === claim.targetNamespace &&
    m.leaseToken === claim.leaseToken &&
    (m.leaseExpiresAt ?? 0) > now
  );
}

/** May a new batch claim the migration? (No live lease held by someone else.) */
export function canClaim(m: RunState, now: number): boolean {
  return m.status === "running" && !(m.leaseToken && (m.leaseExpiresAt ?? 0) > now);
}

/** A running migration whose lease expired without progress is stalled and may be retried. */
export function isStalled(m: RunState, now: number): boolean {
  return m.status === "running" && (m.leaseExpiresAt ?? 0) <= now && !!m.leaseToken;
}
