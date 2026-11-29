import { isApiError } from '@webster/sdk';

export function errorText(e: unknown): string {
  if (isApiError(e)) {
    const d = (e.details as { diagnostics?: { code: string; message: string }[] } | undefined)?.diagnostics;
    return d?.length ? `${e.message}\n${d.slice(0, 5).map((x) => `${x.code} ${x.message}`).join('\n')}` : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
