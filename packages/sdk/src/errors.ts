/**
 * Error types of the WEBSTER SDK.
 *
 * Every non-2xx HTTP response becomes an {@link ApiError} carrying the wire envelope
 * `{"error":{"code","message","details"}}` (OpenAPI `Error`). Transport failures (DNS, connection reset,
 * aborted, CORS) become a {@link NetworkError}. Nothing else is thrown by `client.call`.
 */
import type { components } from './generated/openapi.js';

export type ErrorCode = components['schemas']['ErrorCode'];
export type ErrorEnvelope = components['schemas']['Error'];
export type ErrorDetails = ErrorEnvelope['error']['details'];

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /** HTTP status code. */
  readonly status: number;
  /**
   * Backend error code (OpenAPI `ErrorCode`), or a generic code derived from the status when the body is
   * not an error envelope or carries a code this SDK version does not know (OpenAPI: unknown codes MUST be
   * treated as the generic error of the status class). Unknown codes are kept verbatim in `code`;
   * use {@link ApiError.known} to branch on known ones.
   */
  readonly code: ErrorCode | (string & {});
  readonly details: ErrorDetails;
  /** From `Retry-After` (seconds) or `details.retry_after_ms`. */
  readonly retryAfterMs: number | undefined;
  /** `X-Request-Id` when the server sent one. */
  readonly requestId: string | undefined;
  /** operationId that failed, if the call went through `client.call`. */
  readonly operationId: string | undefined;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: ErrorDetails;
    retryAfterMs?: number;
    requestId?: string;
    operationId?: string;
  }) {
    super(init.message);
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? {};
    this.retryAfterMs = init.retryAfterMs;
    this.requestId = init.requestId;
    this.operationId = init.operationId;
  }

  /** True for `501 Not Implemented` (a server module that is not built yet). UIs show a "coming soon" state. */
  get notImplemented(): boolean {
    return this.status === 501;
  }

  /** True for 401 (`unauthenticated` / `session_expired`). */
  get unauthenticated(): boolean {
    return this.status === 401;
  }

  /** Narrowing helper: `err.known('handle_taken')`. */
  known<C extends ErrorCode>(code: C): boolean {
    return this.code === code;
  }
}

export class NetworkError extends Error {
  override readonly name = 'NetworkError';
  readonly code = 'network' as const;
  readonly operationId: string | undefined;
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown, operationId?: string) {
    super(message);
    this.cause = cause;
    this.operationId = operationId;
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError || (typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'ApiError');
}

export function isNetworkError(e: unknown): e is NetworkError {
  return e instanceof NetworkError || (typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'NetworkError');
}

/** True when `e` is a 501 from a server module that is not implemented yet. */
export function isNotImplemented(e: unknown): boolean {
  return isApiError(e) && e.status === 501;
}

/** Generic code of an HTTP status class, used when the body carries no (known) code. */
export function genericCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'validation_failed';
    case 401:
      return 'unauthenticated';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 410:
      return 'gone';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 422:
      return 'validation_failed';
    case 429:
      return 'rate_limited';
    case 501:
      return 'not_implemented';
    case 502:
    case 503:
    case 504:
      return 'unavailable';
    default:
      return status >= 500 ? 'internal' : 'validation_failed';
  }
}

/** Builds an ApiError from a fetch Response (body not yet consumed). */
export async function apiErrorFromResponse(res: Response, operationId?: string): Promise<ApiError> {
  let code = genericCodeForStatus(res.status);
  let message = res.statusText || `HTTP ${res.status}`;
  let details: ErrorDetails = {};
  try {
    const text = await res.text();
    if (text) {
      const parsed = JSON.parse(text) as unknown;
      const err = (parsed as { error?: unknown } | null)?.error;
      if (err && typeof err === 'object') {
        const e = err as { code?: unknown; message?: unknown; details?: unknown };
        if (typeof e.code === 'string' && /^[a-z][a-z0-9_]*$/.test(e.code)) code = e.code;
        if (typeof e.message === 'string') message = e.message;
        if (e.details && typeof e.details === 'object') details = e.details as ErrorDetails;
      }
    }
  } catch {
    // Non-JSON error body: keep the generic code.
  }
  let retryAfterMs: number | undefined;
  const ra = res.headers.get('retry-after');
  if (ra && /^\d+$/.test(ra.trim())) retryAfterMs = Number(ra.trim()) * 1000;
  if (retryAfterMs === undefined && typeof details.retry_after_ms === 'number') retryAfterMs = details.retry_after_ms;
  const requestId = res.headers.get('x-request-id') ?? undefined;
  return new ApiError({ status: res.status, code, message, details, retryAfterMs, requestId, operationId });
}
