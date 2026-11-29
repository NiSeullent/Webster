'use client';
/**
 * Data hooks over the SDK for client components. Small on purpose (no cache library): every screen gets explicit
 * loading / error / empty / not-implemented states through <QueryState> (src/lib/api/QueryState.tsx).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CallInit, OperationId, PageItem, PagedOperationId, ResponseData } from '@webster/sdk';
import { browserApi } from './browser';

export interface QueryResult<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  /** Re-runs the request (keeps the old data visible). */
  reload: () => void;
  /** Replaces the local data (optimistic updates). */
  setData: (next: T | ((prev: T | undefined) => T)) => void;
}

/** Calls an operation on mount and whenever `init` changes (compared by value). */
export function useApiQuery<I extends OperationId>(
  operationId: I,
  init?: CallInit<I>,
  options: { enabled?: boolean } = {},
): QueryResult<ResponseData<I>> {
  const enabled = options.enabled ?? true;
  const key = useMemo(() => JSON.stringify([operationId, init ?? null]), [operationId, init]);
  const [state, setState] = useState<{ data?: ResponseData<I>; error?: unknown; loading: boolean }>({ loading: enabled });
  const [nonce, setNonce] = useState(0);
  const initRef = useRef(init);
  initRef.current = init;

  useEffect(() => {
    if (!enabled) {
      setState((s) => ({ ...s, loading: false }));
      return;
    }
    const ctrl = new AbortController();
    setState((s) => ({ data: s.data, loading: true }));
    const call = browserApi().call as (op: OperationId, init: unknown) => Promise<ResponseData<I>>;
    call(operationId, { ...(initRef.current ?? {}), signal: ctrl.signal })
      .then((data) => !ctrl.signal.aborted && setState({ data, loading: false }))
      .catch((error: unknown) => {
        if (ctrl.signal.aborted || (error as { name?: string })?.name === 'AbortError') return;
        setState((s) => ({ data: s.data, error, loading: false }));
      });
    return () => ctrl.abort();
  }, [key, nonce, enabled, operationId]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback(
    (next: ResponseData<I> | ((prev: ResponseData<I> | undefined) => ResponseData<I>)) =>
      setState((s) => ({ ...s, data: typeof next === 'function' ? (next as (p: ResponseData<I> | undefined) => ResponseData<I>)(s.data) : next })),
    [],
  );
  return { data: state.data, error: state.error, loading: state.loading, reload, setData };
}

export interface CursorListResult<T> {
  items: T[];
  error: unknown;
  /** First page loading. */
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
  setItems: (fn: (items: T[]) => T[]) => void;
}

/** Cursor-paged list (`{ items, next_cursor }`) with "load more". */
export function useCursorList<I extends PagedOperationId>(
  operationId: I,
  init?: CallInit<I>,
  options: { enabled?: boolean; limit?: number } = {},
): CursorListResult<PageItem<I>> {
  const enabled = options.enabled ?? true;
  const key = useMemo(() => JSON.stringify([operationId, init ?? null, options.limit ?? null]), [operationId, init, options.limit]);
  const [items, setItems] = useState<PageItem<I>[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nonce, setNonce] = useState(0);
  const initRef = useRef(init);
  initRef.current = init;
  const ctrlRef = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    async (after: string | null, signal: AbortSignal) => {
      const base = (initRef.current ?? {}) as { query?: Record<string, unknown> };
      const query = { ...(base.query ?? {}), ...(options.limit ? { limit: options.limit } : {}), ...(after ? { cursor: after } : {}) };
      const call = browserApi().call as (op: OperationId, init: unknown) => Promise<{ items: PageItem<I>[]; next_cursor: string | null }>;
      return call(operationId, { ...base, query, signal });
    },
    [operationId, options.limit],
  );

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLoading(true);
    setError(undefined);
    fetchPage(null, ctrl.signal)
      .then((page) => {
        if (ctrl.signal.aborted) return;
        setItems(page.items);
        setCursor(page.next_cursor);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') return;
        setError(e);
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [key, nonce, enabled, fetchPage]);

  const loadMore = useCallback(() => {
    if (!cursor || loadingMore) return;
    const ctrl = new AbortController();
    setLoadingMore(true);
    fetchPage(cursor, ctrl.signal)
      .then((page) => {
        setItems((prev) => [...prev, ...page.items]);
        setCursor(page.next_cursor);
      })
      .catch((e: unknown) => setError(e))
      .finally(() => setLoadingMore(false));
  }, [cursor, loadingMore, fetchPage]);

  return {
    items,
    error,
    loading,
    loadingMore,
    hasMore: Boolean(cursor),
    loadMore,
    reload: useCallback(() => setNonce((n) => n + 1), []),
    setItems: useCallback((fn: (items: PageItem<I>[]) => PageItem<I>[]) => setItems(fn), []),
  };
}

export interface MutationResult<A extends unknown[], R> {
  run: (...args: A) => Promise<R | undefined>;
  pending: boolean;
  error: unknown;
  reset: () => void;
}

/** Wraps an async action with pending / error state. `run` never throws; it resolves undefined on failure. */
export function useMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>): MutationResult<A, R> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const run = useCallback(async (...args: A) => {
    setPending(true);
    setError(undefined);
    try {
      return await fnRef.current(...args);
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setPending(false);
    }
  }, []);
  return { run, pending, error, reset: useCallback(() => setError(undefined), []) };
}
