'use client';
/**
 * Browser SDK client: same-origin (`/v1` is rewritten to the Go API), cookie mode with `X-Webster-CSRF: 1`
 * (ADR-0304). Import `api` in client components and hooks.
 */
import { createClient, type WebsterClient } from '@webster/sdk';

let client: WebsterClient | null = null;

export function browserApi(): WebsterClient {
  if (!client) {
    client = createClient({
      baseUrl: '',
      auth: { mode: 'cookie' },
      headers: (): Record<string, string> => (typeof navigator !== 'undefined' ? { 'accept-language': navigator.language } : {}),
    });
  }
  return client;
}
