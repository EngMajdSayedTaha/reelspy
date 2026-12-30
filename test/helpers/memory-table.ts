import type { SupabaseClient } from "@supabase/supabase-js";

// An in-memory stand-in for one or more Supabase tables.
//
// fakeAdminSupabase (fake-supabase.ts) returns ONE canned result for every
// query, which is enough for a route that reads once and writes once. The
// waitlist gate is different: a single call reads by user_id, then by email,
// then inserts, then runs two counting queries — and each has to see the
// effects of the last. So this fake keeps actual rows and applies the filters.
//
// Supports the subset the waitlist code uses:
//   from(t).select(cols, {count, head}).eq().is().lt().gte().in().order().range()
//     .limit().maybeSingle()
//   await from(t).select(...)                    -> { data, count, error }
//   from(t).insert(row).select().maybeSingle()
//   from(t).update(patch).eq(...).select().maybeSingle()
//   from(t).upsert(row, { onConflict })          (awaited)
//   from(t).delete().eq(...)                     (awaited)

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

export type MemoryDb = {
  client: SupabaseClient;
  tables: Record<string, Row[]>;
  /** Auto-increment source for `queue_number`, mirroring the identity column. */
  nextQueueNumber: number;
};

type TableOptions = {
  /** Column sets that must be unique; a clash fails the insert with 23505. */
  unique?: string[][];
  /** Column defaults the database would fill in on insert. */
  defaults?: Row;
};

type DbError = { code: string; message: string };

export function memoryDb(
  seed: Record<string, Row[]> = {},
  options: Record<string, TableOptions> = {}
): MemoryDb {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));

  const db: MemoryDb = {
    tables,
    nextQueueNumber:
      Math.max(0, ...(tables.waitlist_entries ?? []).map((r) => Number(r.queue_number) || 0)) + 1,
    client: null as unknown as SupabaseClient,
  };

  function table(name: string): Row[] {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  }

  function builder(name: string) {
    const filters: Filter[] = [];
    const sorts: { col: string; sign: 1 | -1 }[] = [];
    let max = Infinity;
    let headOnly = false;
    let wantCount = false;
    let pending: { kind: "insert" | "update" | "upsert" | "delete"; payload: Row } | null = null;

    const matched = () => table(name).filter((r) => filters.every((f) => f(r)));

    const apply = (): { data: Row[]; error: DbError | null } => {
      // Copies, like rows off the wire: a caller holding a result must not see
      // later writes through it.
      if (!pending) {
        // Compared as text, which is right for the ISO timestamps sorted on here.
        const rows = matched().sort((a, b) => {
          for (const { col, sign } of sorts) {
            const order = String(a[col] ?? "").localeCompare(String(b[col] ?? ""));
            if (order) return order * sign;
          }
          return 0;
        });
        return { data: rows.slice(0, max).map((r) => ({ ...r })), error: null };
      }
      const { kind, payload } = pending;

      if (kind === "insert" || kind === "upsert") {
        const rows = table(name);
        if (kind === "upsert") {
          const key = Object.keys(payload)[0]!;
          const existing = rows.find((r) => r[key] === payload[key]);
          if (existing) {
            Object.assign(existing, payload);
            return { data: [existing], error: null };
          }
        }
        // Stamped like Postgres would (`default now()`), not at the epoch:
        // code that filters on a recency window (`created_at >= <now - 1h>`)
        // has to see a freshly inserted row as recent, or the fake silently
        // exercises the wrong branch.
        const now = new Date().toISOString();
        const row: Row = {
          id: payload.id ?? `row-${rows.length + 1}`,
          created_at: payload.created_at ?? now,
          updated_at: now,
          ...options[name]?.defaults,
          ...payload,
        };
        const clash = options[name]?.unique?.some((cols) =>
          rows.some((r) => cols.every((c) => r[c] != null && r[c] === row[c]))
        );
        if (clash) {
          return { data: [], error: { code: "23505", message: "duplicate key value" } };
        }
        if (name === "waitlist_entries" && row.queue_number == null) {
          row.queue_number = db.nextQueueNumber++;
        }
        rows.push(row);
        return { data: [row], error: null };
      }

      if (kind === "update") {
        const hits = matched();
        for (const r of hits) Object.assign(r, payload);
        return { data: hits, error: null };
      }

      // delete
      const hits = matched();
      tables[name] = table(name).filter((r) => !hits.includes(r));
      return { data: hits, error: null };
    };

    const terminal = () => {
      const { data, error } = apply();
      return {
        data: headOnly ? null : data,
        count: wantCount ? data.length : null,
        error,
      };
    };

    const chain: Record<string, unknown> = {};
    Object.assign(chain, {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.count) wantCount = true;
        if (opts?.head) headOnly = true;
        return chain;
      },
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      neq: (col: string, val: unknown) => {
        filters.push((r) => r[col] !== val);
        return chain;
      },
      lt: (col: string, val: unknown) => {
        // Numeric when both sides are numbers, otherwise as text (ISO dates).
        filters.push((r) => {
          const [a, b] = [Number(r[col]), Number(val)];
          return Number.isNaN(a) || Number.isNaN(b) ? String(r[col]) < String(val) : a < b;
        });
        return chain;
      },
      gte: (col: string, val: unknown) => {
        filters.push((r) => String(r[col]) >= String(val));
        return chain;
      },
      // Postgres IS NULL / IS NOT NULL. Treats undefined as null, since a fake
      // row that simply omits a nullable column is the same thing as one that
      // stores null in it.
      is: (col: string, val: unknown) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return chain;
      },
      lte: () => chain,
      ilike: () => chain,
      or: () => chain,
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        sorts.push({ col, sign: opts?.ascending === false ? -1 : 1 });
        return chain;
      },
      range: () => chain,
      limit: (count: number) => {
        max = count;
        return chain;
      },
      insert: (payload: Row) => {
        pending = { kind: "insert", payload };
        return chain;
      },
      update: (payload: Row) => {
        pending = { kind: "update", payload };
        return chain;
      },
      upsert: (payload: Row) => {
        pending = { kind: "upsert", payload };
        return chain;
      },
      delete: () => {
        pending = { kind: "delete", payload: {} };
        return chain;
      },
      maybeSingle: async () => {
        const { data } = apply();
        return { data: data[0] ?? null, error: null };
      },
      single: async () => {
        const { data } = apply();
        return { data: data[0] ?? null, error: null };
      },
      then(resolve: (value: ReturnType<typeof terminal>) => void) {
        resolve(terminal());
      },
    });
    return chain;
  }

  db.client = {
    from: (name: string) => builder(name),
    rpc: async () => ({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null }),
  } as unknown as SupabaseClient;

  return db;
}
