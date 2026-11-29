/**
 * @webster/sdk — typed WEBSTER API client.
 *
 * ```ts
 * import { createClient } from '@webster/sdk';
 * const api = createClient({ baseUrl: '', auth: { mode: 'cookie' } });
 * const me = await api.call('getMe');
 * await api.call('followUser', { path: { userId }, body: { via_site_id } });
 * ```
 *
 * Wire names are unchanged (snake_case, ADR-0001 §3.1). Realtime: `@webster/sdk/realtime`.
 * PlatformHost: `@webster/sdk/platform-host`.
 */
export * from './client.js';
export * from './errors.js';
export * from './pagination.js';
export * from './upload.js';
export type { components, operations, paths } from './generated/openapi.js';
export { OPERATION_COUNT, type HttpMethod } from './generated/operations.js';
