/**
 * Multipart upload helper for `uploadMedia` (`POST /v1/media`, OpenAPI `MediaUpload`).
 */
import type { MultipartFile, Schema, WebsterClient } from './client.js';

export type AssetPurpose = Schema<'AssetPurpose'>;

export interface UploadMediaInput {
  /** Browser `Blob`/`File`, or a React Native file descriptor `{ uri, name, type }`. */
  file: MultipartFile;
  purpose: AssetPurpose;
  site_id?: string;
  path?: string;
  alt?: string;
  /** Filename for a Blob without a name. */
  filename?: string;
  signal?: AbortSignal;
}

export function buildMediaFormData(input: UploadMediaInput): FormData {
  const fd = new FormData();
  const f = input.file;
  if (typeof Blob !== 'undefined' && f instanceof Blob) {
    const name = (f as { name?: unknown }).name;
    fd.append('file', f, input.filename ?? (typeof name === 'string' && name ? name : 'upload'));
  } else {
    // React Native: FormData.append accepts { uri, name, type }.
    (fd as unknown as { append(k: string, v: unknown): void }).append('file', f);
  }
  fd.append('purpose', input.purpose);
  if (input.site_id) fd.append('site_id', input.site_id);
  if (input.path) fd.append('path', input.path);
  if (input.alt) fd.append('alt', input.alt);
  return fd;
}

/** Uploads one media object and resolves with the created `Asset`. */
export async function uploadMedia(client: WebsterClient, input: UploadMediaInput): Promise<Schema<'Asset'>> {
  const body = buildMediaFormData(input);
  const init: Record<string, unknown> = { body };
  if (input.signal) init.signal = input.signal;
  return (await (client.call as (op: 'uploadMedia', init: unknown) => Promise<Schema<'Asset'>>)('uploadMedia', init));
}
