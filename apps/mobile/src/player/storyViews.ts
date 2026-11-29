/**
 * Story view recording (G3.STORY, data-model.md §4.4): in story mode the player reports each page view to
 * `recordStoryView` with the page index, and `completed: true` when the last page is viewed. Anonymous viewers are
 * not recorded (the operation needs a session) and neither is the owner (the server ignores the owner too).
 * Failures (rate limits, expiry) never affect playback.
 */
import type { ViewportSignal } from '@webster/wir';

export interface StoryViewApi {
  call(op: 'recordStoryView', init: { path: { storyId: string }; body: { page_index: number; completed: boolean } }): Promise<unknown>;
}

export function createStoryViewRecorder(opts: { api: StoryViewApi; storyId: string; ownerId: string; viewerId: () => string | null }): (s: ViewportSignal) => void {
  let lastIndex = -1;
  return (s) => {
    if (s.name !== 'page_view') return;
    const viewer = opts.viewerId();
    if (!viewer || viewer === opts.ownerId) return;
    if (s.pageIndex === lastIndex) return;
    lastIndex = s.pageIndex;
    const pageIndex = Math.max(0, Math.min(255, s.pageIndex));
    void opts.api
      .call('recordStoryView', { path: { storyId: opts.storyId }, body: { page_index: pageIndex, completed: s.pageIndex >= s.pageCount - 1 } })
      .catch(() => undefined);
  };
}
