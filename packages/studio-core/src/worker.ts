/**
 * Web Worker entry of the Studio language service (`new Worker(new URL(…), { type: 'module' })` in apps/web).
 * Messages: `LsRequest` in, `LsResponse` out (service.ts). Call `startLanguageWorker()` from the worker module
 * (an explicit call, so bundlers never drop the entry as an unused side-effect import).
 */
import { createLanguageService, type LsRequest } from './service.js';

interface WorkerScope {
  onmessage: ((ev: { data: LsRequest }) => void) | null;
  postMessage(msg: unknown): void;
}

let started = false;

export function startLanguageWorker(): void {
  if (started) return;
  started = true;
  const scope = globalThis as unknown as WorkerScope;
  const service = createLanguageService();
  scope.onmessage = (ev) => {
    scope.postMessage(service.handle(ev.data));
  };
}
