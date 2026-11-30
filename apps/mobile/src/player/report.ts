/**
 * Player Report (A9.6.report, G8.2), pure part (tests/player-report.test.ts).
 *
 * The More menu reports the story, the site or the current page. The full report screen is the `/report` route
 * (`?target_type=&target_id=&subject=`, from the W4 mobile-social workstream). The player pushes it when the root
 * navigator has that route; until it is merged — or on a build without it — the menu falls back to an in-player
 * reason list that calls createReport itself, so Report never lands on +not-found. Signed-out viewers are sent to
 * sign in (createReport needs a session; the route is in the signed-in area).
 */
import type { Schema } from '@webster/sdk';

export const REPORT_ROUTE = 'report';

export type PlayerReportType = 'site' | 'page' | 'story';
export type ReportReason = Schema<'ReportReason'>;

export interface ReportTarget {
  type: PlayerReportType;
  id: string;
  label: string;
  /** Shown by the report screen ("Report <subject>"). */
  subject?: string;
}

/** OpenAPI id patterns of the reportable player targets (SiteId, PageId, StoryId). */
const ID: Record<PlayerReportType, RegExp> = {
  site: /^sit_[0-9A-HJKMNP-TV-Z]{26}$/,
  page: /^pag_[0-9A-HJKMNP-TV-Z]{26}$/,
  story: /^sto_[0-9A-HJKMNP-TV-Z]{26}$/,
};

export function reportPath(t: { type: PlayerReportType; id: string; subject?: string }): string {
  const q = new URLSearchParams({ target_type: t.type, target_id: t.id });
  const s = t.subject?.trim().slice(0, 80);
  if (s) q.set('subject', s);
  return `/${REPORT_ROUTE}?${q.toString()}`;
}

/**
 * Targets of the current position: the story (story mode), the site, and the current page on multi-page sites.
 * The site owner gets none (nobody reports their own content; the server answers 409 for it anyway).
 */
export function reportTargets(input: {
  site: { id: string; title: string; owner?: { id: string } | null; pages: ReadonlyArray<{ id: string; key: string; title?: string | null }> };
  pageKey: string | null | undefined;
  story: { id: string } | null | undefined;
  viewerId?: string | null;
}): ReportTarget[] {
  if (input.viewerId && input.site.owner?.id === input.viewerId) return [];
  const out: ReportTarget[] = [];
  if (input.story) out.push({ type: 'story', id: input.story.id, label: 'Report story', subject: `${input.site.title} (story)` });
  out.push({ type: 'site', id: input.site.id, label: 'Report site', subject: input.site.title });
  const page = input.site.pages.find((p) => p.key === input.pageKey);
  if (page && input.site.pages.length > 1) out.push({ type: 'page', id: page.id, label: 'Report this page', ...(page.title ? { subject: page.title } : {}) });
  return out.filter((t) => ID[t.type].test(t.id));
}

export type ReportAction = 'route' | 'inline' | 'signin';

export function reportAction(opts: { routeNames: readonly string[] | undefined; signedIn: boolean }): ReportAction {
  if (!opts.signedIn) return 'signin';
  return opts.routeNames?.includes(REPORT_ROUTE) ? 'route' : 'inline';
}

/** Reasons offered by the in-player fallback (a subset of the ReportReason enum). */
export const PLAYER_REPORT_REASONS: ReadonlyArray<{ value: ReportReason; label: string }> = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate', label: 'Hate speech' },
  { value: 'violence', label: 'Violence' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'child_safety', label: 'Child safety' },
  { value: 'self_harm', label: 'Self-harm' },
  { value: 'scam', label: 'Scam or fraud' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'intellectual_property', label: 'Intellectual property' },
  { value: 'other', label: 'Something else' },
];

export interface ReportApi {
  call(op: 'createReport', args: { body: Schema<'ReportCreate'> }): Promise<unknown>;
}

export type ReportResult = { ok: true } | { ok: false; error: string };

export function createPlayerReporter(api: ReportApi) {
  return {
    async submit(target: { type: PlayerReportType; id: string }, reason: ReportReason, details: string): Promise<ReportResult> {
      const d = details.trim().slice(0, 1000);
      try {
        await api.call('createReport', { body: { target_type: target.type, target_id: target.id, reason, ...(d ? { details: d } : {}) } });
        return { ok: true };
      } catch (e) {
        // 409: the viewer already has an open report on this target — nothing more to do.
        if ((e as { status?: number })?.status === 409) return { ok: true };
        return { ok: false, error: (e as Error)?.message || 'Couldn’t send the report. Try again.' };
      }
    },
  };
}
