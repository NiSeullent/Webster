/**
 * Accessibility model of the viewport (viewport.md §11): landmark labels, live announcements, skip-control
 * and screen-reader action labels, edge indicator labels. Localised for English and Korean; other locales
 * fall back to English. Pure data, shared by the web and native bindings.
 */
import type { ViewportMode } from '@webster/wir';

export type ViewportLocale = 'en' | 'ko';

export function viewportLocale(bcp47: string | undefined): ViewportLocale {
  return bcp47 && /^ko\b/i.test(bcp47) ? 'ko' : 'en';
}

interface Strings {
  pageOf(n: number, total: number): string;
  endOfSite: string;
  endOfSitePreview: string;
  allCaughtUp: string;
  loadingNextSite: string;
  loadFailed: string;
  skipToNextPage: string;
  skipToEndOfSite: string;
  skipToNextSite: string;
  nextPage: string;
  previousPage: string;
  nextSite: string;
  previousSite: string;
  replay: string;
  openInFeed: string;
  openInWebster: string;
  follow: string;
  following: string;
  share: string;
  retry: string;
}

const EN: Strings = {
  pageOf: (n, total) => `Page ${n} of ${total}`,
  endOfSite: 'End of site',
  endOfSitePreview: 'End of site — preview',
  allCaughtUp: "You're all caught up",
  loadingNextSite: 'Loading the next site',
  loadFailed: "Couldn't load the next site",
  skipToNextPage: 'Skip to next page',
  skipToEndOfSite: 'Skip to end of site',
  skipToNextSite: 'Skip to next site',
  nextPage: 'Next page',
  previousPage: 'Previous page',
  nextSite: 'Next site',
  previousSite: 'Previous site',
  replay: 'Replay',
  openInFeed: 'Open in WEBSTER feed',
  openInWebster: 'Open in WEBSTER',
  follow: 'Follow',
  following: 'Following',
  share: 'Share',
  retry: 'Retry',
};

const KO: Strings = {
  pageOf: (n, total) => `${total}페이지 중 ${n}페이지`,
  endOfSite: '사이트의 끝',
  endOfSitePreview: '사이트의 끝 — 미리보기',
  allCaughtUp: '모두 확인했어요',
  loadingNextSite: '다음 사이트를 불러오는 중',
  loadFailed: '다음 사이트를 불러오지 못했어요',
  skipToNextPage: '다음 페이지로 건너뛰기',
  skipToEndOfSite: '사이트 끝으로 건너뛰기',
  skipToNextSite: '다음 사이트로 건너뛰기',
  nextPage: '다음 페이지',
  previousPage: '이전 페이지',
  nextSite: '다음 사이트',
  previousSite: '이전 사이트',
  replay: '처음부터 다시 보기',
  openInFeed: 'WEBSTER 피드에서 보기',
  openInWebster: 'WEBSTER에서 열기',
  follow: '팔로우',
  following: '팔로잉',
  share: '공유',
  retry: '다시 시도',
};

export function strings(locale: ViewportLocale | string): Strings {
  return (locale === 'ko' || /^ko\b/i.test(locale) ? KO : EN);
}

/** V-11.1: `Page n of N — <page title>` (n 1-based). Hidden pages: the title alone. */
export function landmarkLabel(o: { locale: string; linearPosition: number; linearCount: number; title: string; hidden?: boolean }): string {
  if (o.hidden || o.linearPosition < 0) return o.title;
  return `${strings(o.locale).pageOf(o.linearPosition + 1, o.linearCount)} — ${o.title}`;
}

/** V-11.4: a new site in the feed announces `<site title>, <owner>. Page 1 of 3 — <title>`. */
export function newSiteAnnouncement(o: { locale: string; siteTitle: string; ownerName?: string | undefined; pageLabel: string }): string {
  const who = o.ownerName ? `${o.siteTitle}, ${o.ownerName}` : o.siteTitle;
  return `${who}. ${o.pageLabel}`;
}

export function endCardAnnouncement(locale: string, mode: ViewportMode): string {
  const s = strings(locale);
  if (mode === 'feed') return s.allCaughtUp;
  if (mode === 'preview') return s.endOfSitePreview;
  return s.endOfSite;
}

/** V-11.5: the skip control label for a page. */
export function skipControlLabel(o: { locale: string; mode: ViewportMode; isLastPage: boolean; hasNextSite: boolean }): string {
  const s = strings(o.locale);
  if (!o.isLastPage) return s.skipToNextPage;
  if (o.mode === 'feed') return o.hasNextSite ? s.skipToNextSite : s.skipToEndOfSite;
  return s.skipToEndOfSite;
}

/** V-8.4 edge indicator text. */
export function edgeIndicatorLabel(locale: string, direction: 'next' | 'prev', crossesSite: boolean): string {
  const s = strings(locale);
  if (crossesSite) return direction === 'next' ? s.nextSite : s.previousSite;
  return direction === 'next' ? s.nextPage : s.previousPage;
}

export interface ScreenReaderAction {
  readonly name: 'nextPage' | 'previousPage' | 'nextSite' | 'previousSite';
  readonly label: string;
  readonly target: 'next' | 'prev' | 'nextSite' | 'prevSite';
}

/** V-11.6: custom actions of the page region. */
export function screenReaderActions(o: { locale: string; mode: ViewportMode; canNext: boolean; canPrev: boolean; hasNextSite: boolean; hasPrevSite: boolean }): ScreenReaderAction[] {
  const s = strings(o.locale);
  const out: ScreenReaderAction[] = [];
  if (o.canNext) out.push({ name: 'nextPage', label: s.nextPage, target: 'next' });
  if (o.canPrev) out.push({ name: 'previousPage', label: s.previousPage, target: 'prev' });
  if (o.mode === 'feed') {
    if (o.hasNextSite) out.push({ name: 'nextSite', label: s.nextSite, target: 'nextSite' });
    if (o.hasPrevSite) out.push({ name: 'previousSite', label: s.previousSite, target: 'prevSite' });
  }
  return out;
}
