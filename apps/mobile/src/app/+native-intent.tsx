/**
 * Incoming deep links (universal links, App Links, `webster://`) are rewritten by `mapIncomingPath`
 * (src/lib/deeplinks.ts): `/@<handle>` → `/h/<handle>`, `/@<handle>/<slug>[/<page>]` → `/h/<handle>/<slug>[?page=]`;
 * share URLs (`/s/…`, `/st/…`, `/c/…`, `/u/…`) map 1:1 onto routes.
 */
import { mapIncomingPath } from '@/lib/deeplinks';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return mapIncomingPath(path);
}
