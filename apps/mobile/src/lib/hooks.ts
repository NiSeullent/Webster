import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CallInit, OperationId, PageItem, PagedOperationId, ResponseData } from '@webster/sdk';
import { api } from './api';

/** Calls an operation on mount / when `init` changes. Same contract as the web hook (apps/web/src/lib/api/hooks.ts). */
export function useApiQuery<I extends OperationId>(operationId: I, init?: CallInit<I>, options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const key = useMemo(() => JSON.stringify([operationId, init ?? null]), [operationId, init]);
  const [state, setState] = useState<{ data?: ResponseData<I>; error?: unknown; loading: boolean }>({ loading: enabled });
  const [nonce, setNonce] = useState(0);
  const initRef = useRef(init);
  initRef.current = init;
  useEffect(() => {
    if (!enabled) return setState((s) => ({ ...s, loading: false }));
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    (api.call as (op: OperationId, init: unknown) => Promise<ResponseData<I>>)(operationId, initRef.current ?? {})
      .then((data) => live && setState({ data, loading: false }))
      .catch((error: unknown) => live && setState((s) => ({ data: s.data, error, loading: false })));
    return () => {
      live = false;
    };
  }, [key, nonce, enabled, operationId]);
  return { ...state, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/** Cursor-paged list with load-more. */
export function useCursorList<I extends PagedOperationId>(operationId: I, init?: CallInit<I>, options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const key = useMemo(() => JSON.stringify([operationId, init ?? null]), [operationId, init]);
  const [items, setItems] = useState<PageItem<I>[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nonce, setNonce] = useState(0);
  const initRef = useRef(init);
  initRef.current = init;
  const fetchPage = useCallback(
    (after: string | null) => {
      const base = (initRef.current ?? {}) as { query?: Record<string, unknown> };
      return (api.call as (op: OperationId, init: unknown) => Promise<{ items: PageItem<I>[]; next_cursor: string | null }>)(operationId, {
        ...base,
        query: { ...(base.query ?? {}), ...(after ? { cursor: after } : {}) },
      });
    },
    [operationId],
  );
  useEffect(() => {
    if (!enabled) return setLoading(false);
    let live = true;
    setLoading(true);
    setError(undefined);
    fetchPage(null)
      .then((p) => {
        if (!live) return;
        setItems(p.items);
        setCursor(p.next_cursor);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(e);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [key, nonce, enabled, fetchPage]);
  const loadMore = useCallback(() => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    fetchPage(cursor)
      .then((p) => {
        setItems((prev) => [...prev, ...p.items]);
        setCursor(p.next_cursor);
      })
      .catch(setError)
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
    /** Local updates (realtime inserts, optimistic changes). */
    setItems: useCallback((fn: (items: PageItem<I>[]) => PageItem<I>[]) => setItems(fn), []),
  };
}
