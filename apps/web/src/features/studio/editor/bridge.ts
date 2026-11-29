'use client';
/**
 * Main-thread side of the Studio language worker: keeps the worker's file set in sync with the Studio version and
 * exposes compile / diagnostics / completion / hover / definition / signature / rename / format requests.
 * Falls back to the same service in-process when Workers are unavailable.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { LanguageClient, inProcessTransport, type LsTransport, type PreviewResult, type Studio, type StudioState } from '@webster/studio-core';

export class LanguageBridge {
  readonly client: LanguageClient;
  private synced = -1;
  readonly inWorker: boolean;

  constructor() {
    let transport: LsTransport;
    let inWorker = false;
    try {
      const w = new Worker(new URL('./language.worker.ts', import.meta.url), { type: 'module' });
      transport = w as unknown as LsTransport;
      inWorker = true;
    } catch {
      transport = inProcessTransport();
    }
    this.client = new LanguageClient(transport);
    this.inWorker = inWorker;
  }

  /** Make sure the worker has the files of `state.version`. */
  async sync(studio: Studio): Promise<number> {
    const v = studio.getState().version;
    if (v !== this.synced) {
      this.synced = v;
      await this.client.request({ op: 'update', files: studio.sources(), version: v });
    }
    return v;
  }

  async compile(studio: Studio): Promise<PreviewResult & { version: number }> {
    await this.sync(studio);
    return this.client.request({ op: 'compile' });
  }

  dispose(): void {
    this.client.dispose();
  }
}

export function useStudioState(studio: Studio): StudioState {
  return useSyncExternalStore(
    (cb) => studio.subscribe(cb),
    () => studio.getState(),
    () => studio.getState(),
  );
}

/** Debounced preview compile on every content change. */
export function usePreviewCompile(studio: Studio, bridge: LanguageBridge | null, onResult: (r: PreviewResult & { version: number }) => void, delayMs = 250): void {
  const state = useStudioState(studio);
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    const h = setTimeout(() => {
      bridge
        .compile(studio)
        .then((r) => {
          if (!cancelled && r.version === studio.getState().version) onResult(r);
        })
        .catch(() => undefined);
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(h);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.version, bridge]);
}
