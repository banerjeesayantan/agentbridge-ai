import type { EntryId } from "@convex-dev/rag";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import legacyRag, { cloudflareRag } from "../system/ai/rag";

/**
 * Organization-scoped registry of in-flight knowledge-base writes (rows of
 * `fileUploads`). Uploads hold a renewable LEASE; accepted deletions leave a
 * durable INTENT that is removed only once the RAG entry is confirmed gone.
 * Migration start/completion read the whole registry in one transaction, so
 * they cannot interleave with an upload or deletion that has been accepted.
 */

/**
 * Lease granted at reservation and at every renewal. Convex actions are killed
 * after 10 minutes, so a live upload can never outlive a fresh 15-minute lease;
 * renewals at each stage boundary are defense in depth, not a time extension.
 */
export const LEASE_MS = 15 * 60 * 1000;
/** A deletion still unconfirmed after this long is re-driven (idempotently). */
export const DELETE_REDRIVE_MS = 60 * 1000;
/** After this many re-drives the intent is left for manual attention. */
export const MAX_DELETE_REDRIVES = 30;
const MAX_REGISTRY_ROWS = 1001;

export type WriteRow = Doc<"fileUploads">;

export const rowKind = (row: Pick<WriteRow, "kind">): "upload" | "delete" => row.kind ?? "upload";

/** Rows written before leases existed fall back to createdAt + LEASE_MS. */
export const leaseExpiry = (row: Pick<WriteRow, "createdAt" | "leaseExpiresAt">): number =>
  row.leaseExpiresAt ?? row.createdAt + LEASE_MS;

export const isLeaseLive = (row: Pick<WriteRow, "createdAt" | "leaseExpiresAt">, now: number): boolean =>
  leaseExpiry(row) > now;

/** Live upload leases only (expired ones are abandoned and ignored). */
export const liveUploads = (rows: WriteRow[], now: number): WriteRow[] =>
  rows.filter((r) => rowKind(r) === "upload" && isLeaseLive(r, now));

type DbCtx = Pick<MutationCtx, "db">;

export async function listWrites(ctx: DbCtx, organizationId: string): Promise<WriteRow[]> {
  return await ctx.db
    .query("fileUploads")
    .withIndex("by_organization_id", (q) => q.eq("organizationId", organizationId))
    .take(MAX_REGISTRY_ROWS);
}

/**
 * Remove deletion intents whose entry is confirmed gone and (optionally)
 * re-drive stale ones. Returns how many deletions are still unconfirmed.
 *
 * The component's deleteAsync may finish only part of the work in the caller's
 * transaction and queue the rest on a workpool, leaving the entry `ready` with
 * a partial chunk set. An intent is therefore cleared ONLY when the entry can
 * no longer be read.
 */
export async function resolveDeletionIntents(
  ctx: MutationCtx,
  organizationId: string,
  now: number,
  opts: { redrive: boolean },
): Promise<number> {
  const rows = (await listWrites(ctx, organizationId)).filter((r) => rowKind(r) === "delete");
  let pending = 0;
  for (const row of rows) {
    const rag = row.rag === "cloudflare" ? cloudflareRag : legacyRag;
    const entryId = row.entryId as EntryId;
    let entry = await rag.getEntry(ctx, { entryId });
    if (
      entry &&
      opts.redrive &&
      (row.attempts ?? 0) < MAX_DELETE_REDRIVES &&
      now - (row.lastDriveAt ?? row.createdAt) >= DELETE_REDRIVE_MS
    ) {
      // Safe to repeat: it resumes from the first remaining chunk. (It must not
      // be called for a missing entry, which the component rejects.)
      await rag.deleteAsync(ctx, { entryId });
      await ctx.db.patch(row._id, { lastDriveAt: now, attempts: (row.attempts ?? 0) + 1 });
      entry = await rag.getEntry(ctx, { entryId });
    }
    if (!entry) await ctx.db.delete(row._id);
    else pending++;
  }
  return pending;
}
