// node --test (Node ≥ 22.18 strips TypeScript types). Viewport signal uploads (viewport.md §13, src/player/signals.ts):
// batches flushed when the page is hidden or unloaded must use fetch keepalive, otherwise the browser aborts them with
// the document and the server only sees a cancelled request (logged as 503 on postFeedSignals in every real suite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// `@/lib/api/browser` is a Next.js path alias: point it at a stub whose client records the calls.
const stub = 'export const browserApi = () => globalThis.__signalsApi;';
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { if (s === '@/lib/api/browser') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true }; return n(s, c); }`,
    ),
);

const calls = [];
globalThis.__signalsApi = { call: async (op, init) => void calls.push({ op, init }) };
const handlers = {};
globalThis.document = { visibilityState: 'visible', addEventListener: (t, f) => (handlers[t] = f), removeEventListener() {} };
globalThis.window = { addEventListener: (t, f) => (handlers[t] = f), removeEventListener() {} };

const { createSignalUploader } = await import('../../src/player/signals.ts');

const SITE = 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const signal = (i) => ({ name: 'page_view', siteId: SITE, buildId: 'bld_01J9Z8Q4X3K7M2N5P6R8S9T0VW', mode: 'standalone', visitId: 'v1', at: Date.now(), pageId: 'home', pageIndex: i, pageCount: 3, entry: 'initial' });
const settle = () => new Promise((r) => setTimeout(r, 0));

test('an ordinary flush is a normal request', async () => {
  calls.length = 0;
  const up = createSignalUploader();
  up.push(signal(0));
  await up.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'postFeedSignals');
  assert.equal(calls[0].init.keepalive, undefined);
  up.dispose();
});

test('pagehide and visibilitychange(hidden) flush with keepalive, in batches small enough for the keepalive quota', async () => {
  calls.length = 0;
  const up = createSignalUploader();
  for (let i = 0; i < 150; i++) up.push(signal(i % 3));
  handlers.pagehide();
  await settle();
  assert.ok(calls.length >= 2, `${calls.length} requests`);
  for (const c of calls) {
    assert.equal(c.init.keepalive, true);
    assert.ok(JSON.stringify(c.init.body).length < 60_000, 'body below the 64 KiB keepalive cap');
  }
  assert.equal(calls.reduce((n, c) => n + c.init.body.signals.length, 0), 150);

  calls.length = 0;
  up.push(signal(1));
  globalThis.document.visibilityState = 'hidden';
  handlers.visibilitychange();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.keepalive, true);
  globalThis.document.visibilityState = 'visible';
  up.dispose();
});
