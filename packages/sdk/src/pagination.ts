/**
 * Cursor pagination helpers (`?cursor=&limit=` → `{ items, next_cursor }`, brief §6).
 */
import type { CallInit, OperationId, ResponseData, WebsterClient } from './client.js';

/** Shape shared by every `*Page` schema. */
export interface CursorPage<T> {
  items: T[];
  next_cursor: string | null;
}

/** Operations whose success body is a cursor page. */
export type PagedOperationId = {
  [I in OperationId]: ResponseData<I> extends { items: unknown[]; next_cursor: string | null } ? I : never;
}[OperationId];

export type PageItem<I extends PagedOperationId> = ResponseData<I> extends { items: (infer T)[] } ? T : never;

export interface PaginateOptions {
  /** Stop after this many pages (default: unlimited). */
  maxPages?: number;
}

/**
 * Iterates pages of a cursor-paged operation, following `next_cursor` until it is null.
 *
 * ```ts
 * for await (const page of paginate(api, 'listNotifications', { query: { limit: 50 } })) { … }
 * ```
 */
export async function* paginate<I extends PagedOperationId>(
  client: WebsterClient,
  operationId: I,
  init?: CallInit<I>,
  options: PaginateOptions = {},
): AsyncGenerator<ResponseData<I>, void, void> {
  let cursor: string | null | undefined = (init as { query?: { cursor?: string } } | undefined)?.query?.cursor;
  let pages = 0;
  const seen = new Set<string>();
  for (;;) {
    const base = (init ?? {}) as { query?: Record<string, unknown> };
    const next = { ...base, query: { ...(base.query ?? {}), ...(cursor ? { cursor } : {}) } };
    const page = (await (client.call as (op: OperationId, init: unknown) => Promise<unknown>)(operationId, next)) as ResponseData<I> &
      CursorPage<unknown>;
    yield page;
    pages++;
    cursor = page.next_cursor;
    if (!cursor || (options.maxPages !== undefined && pages >= options.maxPages)) return;
    if (seen.has(cursor)) return; // defensive: a server repeating a cursor must not loop forever
    seen.add(cursor);
  }
}

/** Collects the items of up to `maxItems` (default 1000) across pages. */
export async function collectAll<I extends PagedOperationId>(
  client: WebsterClient,
  operationId: I,
  init?: CallInit<I>,
  maxItems = 1000,
): Promise<PageItem<I>[]> {
  const out: PageItem<I>[] = [];
  for await (const page of paginate(client, operationId, init)) {
    for (const item of (page as unknown as CursorPage<PageItem<I>>).items) {
      out.push(item);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}
