/**
 * Web Worker entry of the Studio language service (`new Worker(new URL(…), { type: 'module' })` in apps/web).
 * Messages: `LsRequest` in, `LsResponse` out (service.ts).
 */
import { createLanguageService, type LsRequest } from './service.js';

interface WorkerScope {
  onmessage: ((ev: { data: LsRequest }) => void) | null;
  postMessage(msg: unknown): void;
}

const scope = globalThis as unknown as WorkerScope;
const service = createLanguageService();
scope.onmessage = (ev) => {
  scope.postMessage(service.handle(ev.data));
};

export {};
