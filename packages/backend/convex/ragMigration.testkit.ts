/**
 * In-memory stand-ins for the legacy and Cloudflare RAG components, used only
 * by the migration tests. They model the parts of @convex-dev/rag@0.3.3 the
 * migration relies on (replace-by-key add, content-hash dedupe, cursor
 * pagination, chunk storage, delete) with fault-injection hooks. They are
 * MOCKS: they prove AgentBridge's migration logic, not the real component.
 */
type Chunk = { text: string; metadata: Record<string, unknown> };
type Entry = {
  entryId: string;
  key?: string;
  title?: string;
  metadata?: Record<string, unknown>;
  importance: number;
  filterValues: unknown[];
  contentHash?: string;
  status: "ready" | "replaced";
  namespace: string;
  seq: number;
};

export function createFakeRag() {
  const namespaces = new Map<string, { namespaceId: string }>();
  const entries = new Map<string, Entry>();
  const chunks = new Map<string, Chunk[]>();
  let seq = 0;
  const calls = { add: 0, delete: 0, deleteAsync: 0 };
  const pendingDeletes = new Set<string>();
  const hooks: {
    /** Runs before each add; throw to simulate a provider failure. */
    beforeAdd?: (n: number, args: { key?: string }) => void | Promise<void>;
    /** Runs after an add committed (inspect or mutate other fakes here). */
    afterAdd?: (n: number, args: { key?: string }) => void | Promise<void>;
    /** Corrupt the chunks that get stored. */
    transformChunks?: (c: Chunk[]) => Chunk[];
    /**
     * Model the component's deleteAsync when the entry has more chunks than one
     * transaction can delete: the first page is removed, the rest is queued, and
     * the entry stays "ready" with a partial chunk set until finishDeletions().
     */
    deferDeletion?: boolean;
  } = {};

  const nsName = (namespaceId: string) =>
    [...namespaces.entries()].find(([, v]) => v.namespaceId === namespaceId)?.[0];
  const ensureNs = (namespace: string) => {
    if (!namespaces.has(namespace)) namespaces.set(namespace, { namespaceId: `ns_${namespace}` });
    return namespaces.get(namespace)!;
  };
  const publicEntry = (e: Entry) => ({ ...e });

  const rag = {
    async getNamespace(_c: unknown, a: { namespace: string }) {
      return namespaces.get(a.namespace) ?? null;
    },
    async getOrCreateNamespace(_c: unknown, a: { namespace: string }) {
      return { ...ensureNs(a.namespace), status: "ready" as const };
    },
    async list(
      _c: unknown,
      a: { namespaceId?: string; status?: string; paginationOpts?: { cursor: string | null; numItems: number }; limit?: number },
    ) {
      const ns = a.namespaceId ? nsName(a.namespaceId) : undefined;
      const all = [...entries.values()]
        .filter((e) => (ns ? e.namespace === ns : true) && e.status === (a.status ?? "ready"))
        .sort((x, y) => x.seq - y.seq);
      const numItems = a.paginationOpts?.numItems ?? a.limit ?? 100;
      const cursor = a.paginationOpts?.cursor ?? null;
      const start = cursor === null ? 0 : cursor === "end" ? all.length : Number(cursor);
      const page = all.slice(start, start + numItems);
      const isDone = start + page.length >= all.length;
      return { page: page.map(publicEntry), isDone, continueCursor: isDone ? "end" : String(start + page.length) };
    },
    async listChunks(_c: unknown, a: { entryId: string; paginationOpts: { cursor: string | null; numItems: number } }) {
      const all = chunks.get(a.entryId) ?? [];
      const start = a.paginationOpts.cursor === null ? 0 : a.paginationOpts.cursor === "end" ? all.length : Number(a.paginationOpts.cursor);
      const page = all.slice(start, start + a.paginationOpts.numItems).map((c, i) => ({ ...c, order: start + i }));
      const isDone = start + page.length >= all.length;
      return { page, isDone, continueCursor: isDone ? "end" : String(start + page.length) };
    },
    async getEntry(_c: unknown, a: { entryId: string }) {
      const e = entries.get(a.entryId);
      return e ? publicEntry(e) : null;
    },
    async findEntryByContentHash(_c: unknown, a: { namespace: string; key: string; contentHash: string }) {
      const e = [...entries.values()].find(
        (x) => x.namespace === a.namespace && x.key === a.key && x.contentHash === a.contentHash && x.status === "ready",
      );
      return e ? publicEntry(e) : null;
    },
    async add(
      _c: unknown,
      a: {
        namespace: string;
        key?: string;
        title?: string;
        metadata?: Record<string, unknown>;
        importance?: number;
        filterValues?: unknown[];
        contentHash?: string;
        text?: string;
        chunks?: Iterable<Chunk> | AsyncIterable<Chunk>;
      },
    ) {
      const n = ++calls.add;
      await hooks.beforeAdd?.(n, a);
      ensureNs(a.namespace);
      const old = [...entries.values()].find(
        (e) => e.namespace === a.namespace && e.key === a.key && e.status === "ready",
      );
      if (old && a.contentHash !== undefined && old.contentHash === a.contentHash) {
        return { entryId: old.entryId, status: "ready" as const, created: false, replacedEntry: null };
      }
      let stored: Chunk[] = [];
      if (a.chunks) {
        for await (const c of a.chunks as AsyncIterable<Chunk>) stored.push({ text: c.text, metadata: c.metadata ?? {} });
      } else {
        stored = [{ text: a.text ?? "", metadata: {} }];
      }
      if (hooks.transformChunks) stored = hooks.transformChunks(stored);
      const entryId = `${a.namespace}:entry_${++seq}`;
      if (old) old.status = "replaced";
      entries.set(entryId, {
        entryId,
        key: a.key,
        title: a.title,
        metadata: a.metadata,
        importance: a.importance ?? 1,
        filterValues: a.filterValues ?? [],
        contentHash: a.contentHash,
        status: "ready",
        namespace: a.namespace,
        seq,
      });
      chunks.set(entryId, stored);
      await hooks.afterAdd?.(n, a);
      return { entryId, status: "ready" as const, created: true, replacedEntry: old ? publicEntry(old) : null };
    },
    async delete(_c: unknown, a: { entryId: string }) {
      calls.delete++;
      entries.delete(a.entryId);
      chunks.delete(a.entryId);
    },
    async deleteAsync(_c: unknown, a: { entryId: string }) {
      calls.deleteAsync++;
      // Mirrors the component, which rejects a missing entry.
      if (!entries.has(a.entryId)) throw new Error(`Entry ${a.entryId} not found`);
      if (hooks.deferDeletion) {
        chunks.set(a.entryId, (chunks.get(a.entryId) ?? []).slice(1));
        pendingDeletes.add(a.entryId);
        return;
      }
      pendingDeletes.delete(a.entryId);
      entries.delete(a.entryId);
      chunks.delete(a.entryId);
    },
    async search() {
      return { entries: [], text: "" };
    },
  };

  /** Test helper: insert a ready entry directly (bypasses add semantics). */
  function seed(
    namespace: string,
    e: { key: string; chunkTexts: string[]; contentHash?: string; title?: string; metadata?: Record<string, unknown> },
  ) {
    ensureNs(namespace);
    const entryId = `${namespace}:entry_${++seq}`;
    entries.set(entryId, {
      entryId,
      key: e.key,
      title: e.title ?? e.key,
      metadata: e.metadata ?? { filename: e.key },
      importance: 1,
      filterValues: [],
      contentHash: e.contentHash,
      status: "ready",
      namespace,
      seq,
    });
    chunks.set(entryId, e.chunkTexts.map((text, i) => ({ text, metadata: { i } })));
    return entryId;
  }

  return {
    rag,
    seed,
    hooks,
    calls,
    entries: (namespace?: string) =>
      [...entries.values()].filter((e) => e.status === "ready" && (!namespace || e.namespace === namespace)),
    chunksOf: (entryId: string) => chunks.get(entryId) ?? [],
    /** Complete every queued (deferred) deletion, as the component's workpool eventually would. */
    finishDeletions: () => {
      for (const id of pendingDeletes) {
        entries.delete(id);
        chunks.delete(id);
      }
      pendingDeletes.clear();
    },
    removeEntry: (entryId: string) => {
      entries.delete(entryId);
      chunks.delete(entryId);
    },
    reset() {
      namespaces.clear();
      entries.clear();
      chunks.clear();
      seq = 0;
      calls.add = 0;
      calls.delete = 0;
      calls.deleteAsync = 0;
      pendingDeletes.clear();
      hooks.beforeAdd = hooks.afterAdd = hooks.transformChunks = hooks.deferDeletion = undefined;
    },
  };
}

export const legacyFake = createFakeRag();
export const cloudflareFake = createFakeRag();
export const resetMigrationFakes = () => {
  legacyFake.reset();
  cloudflareFake.reset();
};
