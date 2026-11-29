/**
 * What the player's More menu can report (A9.6): the site, the current page (SitePage.id, `pag_…`) and, on
 * `/st/<id>`, the story. Each entry opens the shared ReportSheet (createReport).
 */
import type { Schema } from '@webster/sdk';
import type { PublicSite, Story } from './model';

export interface ReportTarget {
  label: string;
  subject: string;
  target: { target_type: Schema<'ReportTargetType'>; target_id: string };
}

export function reportTargets(site: PublicSite, pageKey: string | null | undefined, story: Story | null): ReportTarget[] {
  if (story) return [{ label: 'Report story', subject: 'this story', target: { target_type: 'story', target_id: story.id } }];
  const out: ReportTarget[] = [{ label: 'Report site', subject: `“${site.title}”`, target: { target_type: 'site', target_id: site.id } }];
  const page = pageKey ? site.pages.find((p) => p.key === pageKey) : undefined;
  if (page) out.push({ label: 'Report this page', subject: `the page “${page.title}”`, target: { target_type: 'page', target_id: page.id } });
  return out;
}
