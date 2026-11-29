'use client';
/**
 * Story views (G3.STORY / data-model.md §4.4): while a signed-in viewer pages through a story at `/st/<id>`, every
 * story page view is recorded with `recordStoryView` (`page_index`), and the last page with `completed: true`. The
 * server marks the story seen for the viewer (ring, `Story.seen`), counts the view and lists the viewer to the owner
 * unless their "Story views" privacy switch is off. The owner's own views are never recorded (also enforced by the
 * server). Each page is recorded once per mount; failures are ignored (views are best-effort, like signals).
 */
import { browserApi } from '@/lib/api/browser';

export interface StoryViewRecorder {
  /** A story page became current (linear index, linear page count). */
  page(pageIndex: number, pageCount: number): void;
  /** The end card of the story was reached (the last page was seen). */
  end(): void;
}

export function createStoryViewRecorder(storyId: string, opts: { viewerId: string | null; ownerId: string }): StoryViewRecorder {
  const sent = new Set<string>();
  const active = Boolean(opts.viewerId) && opts.viewerId !== opts.ownerId;
  const send = (pageIndex: number, completed: boolean) => {
    const key = `${pageIndex}:${completed}`;
    if (!active || sent.has(key)) return;
    sent.add(key);
    void browserApi()
      .call('recordStoryView', { path: { storyId }, body: { page_index: Math.max(0, Math.min(255, pageIndex)), completed } })
      .catch(() => sent.delete(key));
  };
  let last = { index: 0, count: 1 };
  return {
    page(pageIndex, pageCount) {
      last = { index: pageIndex, count: pageCount };
      send(pageIndex, pageCount > 0 && pageIndex >= pageCount - 1);
    },
    end() {
      send(Math.max(0, last.count - 1), true);
    },
  };
}
