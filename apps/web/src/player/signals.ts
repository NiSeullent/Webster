'use client';
/**
 * Viewport signal batching (viewport.md §13): queue, flush at most every 10 s, on backgrounding (visibilitychange
 * hidden / pagehide) and at 200 signals; upload with `postFeedSignals` renamed to the snake_case wire form
 * (ADR-0001 §3.1). Preview Mode never uploads (V-6.10) — the player does not create an uploader there.
 * A 501 (feed module not deployed yet) stops uploading for the session instead of retrying forever.
 */
import type { ViewportSignal } from '@webster/wir';
import { isApiError, type Schema } from '@webster/sdk';
import { browserApi } from '@/lib/api/browser';

type WireSignal = Schema<'SignalBatch'>['signals'][number];

export const FLUSH_INTERVAL_MS = 10_000;
export const MAX_BATCH = 200;
/**
 * Batches sent while the page is hidden or unloading use fetch `keepalive` (the browser would otherwise abort them
 * with the document); browsers cap in-flight keepalive bodies at 64 KiB, so those batches are smaller.
 */
export const KEEPALIVE_BATCH = 100;

/**
 * The viewport engine's clock is monotonic (`performance.now()`, ms since the document started); the wire format is
 * host epoch ms (OpenAPI ViewportSignal.at), which the server checks against its own clock (± 7 days / 5 min). A
 * monotonic reading is shifted by the time origin; a value that already is epoch ms is kept.
 */
export function epochMs(at: number, timeOrigin: number | undefined = typeof performance !== 'undefined' ? performance.timeOrigin : undefined): number {
  if (at > 1e12) return Math.round(at);
  const origin = timeOrigin && timeOrigin > 1e12 ? timeOrigin : Date.now() - (typeof performance !== 'undefined' ? performance.now() : 0);
  return Math.max(0, Math.round(origin + at));
}

/** host.ts signal → OpenAPI ViewportSignal (snake_case, only the declared fields). */
export function toWire(s: ViewportSignal, feedRequestId?: string | null): WireSignal | null {
  if (s.mode === 'preview') return null;
  const base = { site_id: s.siteId, build_id: s.buildId, mode: s.mode, visit_id: s.visitId, at: epochMs(s.at) };
  switch (s.name) {
    case 'page_view': {
      const v: Record<string, unknown> = { ...base, name: 'page_view', page_id: s.pageId, page_index: s.pageIndex, page_count: s.pageCount, entry: s.entry };
      if (feedRequestId) v.feed_request_id = feedRequestId.slice(0, 64);
      return v as WireSignal;
    }
    case 'page_dwell_ms':
      return { ...base, name: 'page_dwell_ms', page_id: s.pageId, page_index: s.pageIndex, value: Math.min(600_000, Math.max(0, Math.round(s.value))), max_scroll_ratio: Math.min(1, Math.max(0, s.maxScrollRatio)) } as WireSignal;
    case 'site_complete':
      return { ...base, name: 'site_complete', pages_viewed: s.pagesViewed, total_dwell_ms: Math.max(0, Math.round(s.totalDwellMs)) } as WireSignal;
    case 'site_skip':
      return { ...base, name: 'site_skip', direction: s.direction, pages_viewed: s.pagesViewed, last_page_index: s.lastPageIndex, total_dwell_ms: Math.max(0, Math.round(s.totalDwellMs)) } as WireSignal;
  }
  return null;
}

export interface SignalUploader {
  push(s: ViewportSignal, feedRequestId?: string | null): void;
  flush(opts?: { keepalive?: boolean }): Promise<void>;
  dispose(): void;
}

let disabled = false;

function clientId(): string {
  try {
    const k = 'wv:client';
    let v = localStorage.getItem(k);
    if (!v) {
      v = (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      localStorage.setItem(k, v);
    }
    return v;
  } catch {
    return 'anonymous';
  }
}

export function createSignalUploader(): SignalUploader {
  let queue: WireSignal[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<void> | null = null;

  const send = async (batch: WireSignal[], keepalive: boolean) => {
    if (disabled || batch.length === 0) return;
    try {
      await browserApi().call('postFeedSignals', { body: { signals: batch }, headers: { 'x-webster-client': clientId() }, ...(keepalive ? { keepalive: true } : {}) });
    } catch (e) {
      if (isApiError(e) && e.status === 501) disabled = true; // the feed module is not deployed: stop for this session
      // Other failures drop the batch: signals are best-effort analytics, never retried into a storm.
    }
  };

  const flush = async (opts?: { keepalive?: boolean }) => {
    if (timer) clearTimeout(timer);
    timer = null;
    const keepalive = opts?.keepalive === true;
    if (keepalive) {
      // The page may be gone before an await resumes: hand every batch to the browser now.
      const pending: Promise<void>[] = [];
      while (queue.length) {
        pending.push(send(queue.slice(0, KEEPALIVE_BATCH), true));
        queue = queue.slice(KEEPALIVE_BATCH);
      }
      inflight = Promise.all(pending).then(() => undefined);
      await inflight;
      return;
    }
    while (queue.length) {
      const batch = queue.slice(0, MAX_BATCH);
      queue = queue.slice(MAX_BATCH);
      inflight = send(batch, false);
      await inflight;
    }
  };

  const schedule = () => {
    if (!timer) timer = setTimeout(() => void flush(), FLUSH_INTERVAL_MS);
  };

  const onHide = () => {
    if (document.visibilityState === 'hidden') void flush({ keepalive: true });
  };
  const onPageHide = () => void flush({ keepalive: true });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
  }

  return {
    push(s, feedRequestId) {
      const w = toWire(s, feedRequestId);
      if (!w || disabled) return;
      queue.push(w);
      if (queue.length >= MAX_BATCH) void flush();
      else schedule();
    },
    flush,
    dispose() {
      void flush({ keepalive: true });
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onHide);
        window.removeEventListener('pagehide', onPageHide);
      }
    },
  };
}
