import { requireOrg, requireRole } from "../lib/auth";
import { ConvexError, v } from "convex/values";
import { 
  contentHashFromArrayBuffer,
  Entry,
  EntryId,
  vEntryId,
} from "@convex-dev/rag";
import { action, mutation, query, QueryCtx } from "../_generated/server";
import { extractTextContent } from "../lib/extractTextContent";
import { getRagForOrganization, getRagForOrganizationTx } from "../lib/ragProvider";
import { DELETE_REDRIVE_MS } from "../lib/knowledgeWrites";
import { Id } from "../_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { internal } from "../_generated/api";
import { limitError } from "../lib/entitlements";
import { INPUT, assertOptionalText } from "../lib/limits";
import { validateUpload } from "../lib/fileValidation";

export const deleteFile = mutation({
  args: {
    entryId: vEntryId,
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireRole(ctx, "admin");
    // Read the migration state with ctx.db so it is part of THIS transaction: a
    // migration start that races this deletion conflicts (OCC) and one of the
    // two retries against the other's committed state.
    const { rag, namespace: ragNamespace, migrationStatus, provider } = await getRagForOrganizationTx(ctx, orgId);
    if (migrationStatus === "running" || migrationStatus === "failed") {
      throw new ConvexError({
        code: "SERVICE_UNAVAILABLE",
        message: "Knowledge-base changes are temporarily paused while the embedding migration runs or needs attention.",
      });
    }

    const namespace = await rag.getNamespace(ctx, {
      namespace: ragNamespace,
    });

    if (!namespace) {
      throw new ConvexError({ code: "NOT_FOUND", message: "Not found" });
    }

    const entry = await rag.getEntry(ctx, {
      entryId: args.entryId,
    });

    if (!entry) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Entry not found",
      });
    }

    if (entry.metadata?.uploadedBy !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Not found",
      });
    }

    if (entry.metadata?.storageId) {
      await ctx.storage.delete(entry.metadata.storageId as Id<"_storage">)
    }

    await rag.deleteAsync(ctx, {
      entryId: args.entryId
    });

    // deleteAsync finishes only the first page of chunk deletion inside this
    // transaction and queues the rest on the component's workpool; meanwhile the
    // entry stays "ready" with a partial chunk set. Record a durable intent in
    // the same transaction so migration cannot start, copy or complete until
    // the entry is confirmed gone.
    if (await rag.getEntry(ctx, { entryId: args.entryId })) {
      await ctx.db.insert("fileUploads", {
        organizationId: orgId,
        key: entry.key ?? "",
        createdAt: Date.now(),
        kind: "delete",
        entryId: args.entryId,
        rag: provider,
        attempts: 0,
      });
      await ctx.scheduler.runAfter(DELETE_REDRIVE_MS, internal.system.fileUploads.sweepDeletions, {
        organizationId: orgId,
      });
    }
  },
});

export const addFile = action({
  args: {
    filename: v.string(),
    // Accepted for backwards compatibility with older clients; IGNORED. The
    // type is derived and verified server-side (lib/fileValidation.ts).
    mimeType: v.optional(v.string()),
    bytes: v.bytes(),
    category: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireRole(ctx, "admin");

    const check = validateUpload(args.filename, args.bytes);
    if (!check.ok) throw new ConvexError({ code: "BAD_REQUEST", message: check.reason });
    const category = assertOptionalText(args.category, INPUT.NAME_MAX, "category");

    const entitlements = await ctx.runQuery(internal.system.subscriptions.getEntitlements, {
      organizationId: orgId,
    });

    // Atomic limit check + reservation (no check-then-act race).
    const slot = await ctx.runMutation(internal.system.fileUploads.reserveSlot, {
      organizationId: orgId,
      key: check.filename,
      limit: entitlements.limits.knowledgeFiles,
    });
    if (!slot.ok && slot.reason === "migration") {
      throw new ConvexError({
        code: "SERVICE_UNAVAILABLE",
        message: "New knowledge-base uploads are paused while the embedding migration runs or needs attention.",
      });
    }
    if (!slot.ok) {
      throw new ConvexError(limitError("knowledge-base file", slot.used, slot.limit, entitlements.periodEnd));
    }

    // Model-based extraction (images, PDFs, HTML) is a metered AI operation.
    const metered = check.kind !== "text";
    const requestId = `ingest:${slot.slotId}`;
    let storageId: Id<"_storage"> | undefined;
    let charged = false;
    let committed = false;

    try {
      const { rag: activeRag, namespace: ragNamespace, migrationStatus, provider } = await getRagForOrganization(ctx, orgId);
      if (migrationStatus === "running" || migrationStatus === "failed") {
        throw new ConvexError({
          code: "SERVICE_UNAVAILABLE",
          message: "New knowledge-base uploads are paused while the embedding migration runs or needs attention.",
        });
      }

      if (metered) {
        const usage = await ctx.runMutation(internal.system.usage.consume, {
          organizationId: orgId,
          metric: "aiMessages",
          requestId,
          operationKey: `file-ingestion:${requestId}`,
        });
        if (!usage.allowed) {
          throw new ConvexError(limitError("AI message", usage.used, usage.limit, usage.resetsAt));
        }
        charged = true;
      }

      // Renew the lease and re-confirm routing at each stage boundary and right
      // before the RAG write: an expired/stale upload must abort, never write
      // into a namespace a migration has since taken over.
      const renew = async () => {
        const r = await ctx.runMutation(internal.system.fileUploads.renewSlot, {
          slotId: slot.slotId,
          expectedNamespace: ragNamespace,
          expectedProvider: provider,
        });
        if (!r.ok) {
          throw new ConvexError({
            code: "SERVICE_UNAVAILABLE",
            message:
              r.reason === "migration"
                ? "New knowledge-base uploads are paused while the embedding migration runs or needs attention."
                : "The knowledge base changed while this upload was being prepared. Please retry the upload.",
          });
        }
      };

      storageId = await ctx.storage.store(new Blob([args.bytes], { type: check.mimeType }));
      await renew();

      const text = await extractTextContent(ctx, {
        storageId,
        filename: check.filename,
        bytes: args.bytes,
        mimeType: check.mimeType,
      });

      await renew();
      const { entryId, created, replacedEntry } = await activeRag.add(ctx, {
        // SUPER IMPORTANT: What search space to add this to. You cannot search across namespaces,
        // If not added, it will be considered global (we do not want this)
        namespace: ragNamespace,
        text,
        key: check.filename,
        title: check.filename,
        metadata: {
          storageId, // Important for file deletion
          uploadedBy: orgId, // Important for deletion
          filename: check.filename,
          category: category ?? null,
        } as EntryMetadata,
        contentHash: await contentHashFromArrayBuffer(args.bytes), // To avoid re-inserting if the file content hasn't changed
      });
      committed = true;

      if (!created) {
        // Duplicate content is already indexed. Blob cleanup is best-effort.
        await ctx.storage.delete(storageId).catch((error) => {
          console.error("ALERT: duplicate upload blob cleanup failed", String(error).slice(0, 200));
        });
      } else {
        // Replacing a same-named file must not orphan the previous blob.
        const oldStorageId = (replacedEntry?.metadata as EntryMetadata | undefined)?.storageId;
        if (oldStorageId && oldStorageId !== storageId) {
          await ctx.storage.delete(oldStorageId).catch((error) => {
            console.error("ALERT: replaced upload blob cleanup failed", String(error).slice(0, 200));
          });
        }
      }

      return { entryId };
    } catch (error) {
      if (!committed && storageId) await ctx.storage.delete(storageId).catch(() => {});
      if (!committed && charged) {
        await ctx.runMutation(internal.system.usage.refund, {
          organizationId: orgId,
          requestId,
          operationKey: `file-ingestion:${requestId}`,
        });
      }
      if (error instanceof ConvexError) throw error;
      console.error("ALERT: knowledge file ingestion failed", { organizationId: orgId, error: String(error).slice(0, 300) });
      throw new ConvexError({ code: "BAD_GATEWAY", message: "The file could not be processed. You were not charged." });
    } finally {
      await ctx.runMutation(internal.system.fileUploads.releaseSlot, { slotId: slot.slotId });
    }
  },
});

/**
 * Download link for one knowledge file. Ownership is enforced here, at
 * issuance, instead of listing permanent storage URLs to every caller.
 */
export const getDownloadUrl = action({
  args: { entryId: vEntryId },
  handler: async (ctx, args): Promise<string> => {
    const { orgId } = await requireOrg(ctx);
    const { rag, namespace: ragNamespace } = await getRagForOrganization(ctx, orgId);
    const namespace = await rag.getNamespace(ctx, { namespace: ragNamespace });
    const entry = namespace ? await rag.getEntry(ctx, { entryId: args.entryId }) : null;
    const metadata = entry?.metadata as EntryMetadata | undefined;
    if (!namespace || !entry || metadata?.uploadedBy !== orgId || !metadata.storageId) {
      throw new ConvexError({ code: "NOT_FOUND", message: "Not found" });
    }
    const url = await ctx.storage.getUrl(metadata.storageId);
    if (!url) throw new ConvexError({ code: "NOT_FOUND", message: "Not found" });
    return url;
  },
});

export const list = query({
  args: {
    category: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireOrg(ctx);
    const { rag, namespace: ragNamespace } = await getRagForOrganization(ctx, orgId);

    const namespace = await rag.getNamespace(ctx, {
      namespace: ragNamespace,
    });

    if (!namespace) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const results = await rag.list(ctx, {
      namespaceId: namespace.namespaceId,
      paginationOpts: args.paginationOpts,
    });

    const files = await Promise.all(
      results.page.map((entry) => convertEntryToPublicFile(ctx, entry))
    );

    const filteredFiles = args.category
      ? files.filter((file) => file.category === args.category)
      : files;

    return {
      page: filteredFiles,
      isDone: results.isDone,
      continueCursor: results.continueCursor,
    };
  },
});

export type PublicFile = {
  id: EntryId,
  name: string;
  type: string;
  size: string;
  status: "ready" | "processing" | "error";
  category?: string;
};

type EntryMetadata = {
  storageId: Id<"_storage">;
  uploadedBy: string;
  filename: string;
  category: string | null;
};

async function convertEntryToPublicFile(
  ctx: QueryCtx,
  entry: Entry,
): Promise<PublicFile> {
  const metadata = entry.metadata as EntryMetadata | undefined;
  const storageId = metadata?.storageId;

  let fileSize = "unknown";

  if (storageId) {
    try {
      const storageMetadata = await ctx.db.system.get(storageId);
      if (storageMetadata) {
        fileSize = formatFileSize(storageMetadata.size);
      }
    } catch (error) {
      console.error("Failed to get storage metadata: ", error);
    }
  }

  const filename = entry.key || "Unknown";
  const extension = filename.split(".").pop()?.toLowerCase() || "txt";

  let status: "ready" | "processing" | "error" = "error";
  if (entry.status === "ready") {
    status = "ready"
  } else if (entry.status === "pending") {
    status = "processing"
  }

  return {
    id: entry.entryId,
    name: filename,
    type: extension,
    size: fileSize,
    status,
    category: metadata?.category || undefined,
  };
};

function formatFileSize(bytes: number): string {
  if (bytes === 0) {
    return "0 B";
  }

  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${Number.parseFloat((bytes / k ** i).toFixed(1))} ${sizes[i]}`;
};

