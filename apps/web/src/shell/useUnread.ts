'use client';
import { useEffect, useState } from 'react';
import { browserApi } from '@/lib/api/browser';
import { useRealtime } from '@/lib/realtime';

/** Unread notification count: REST on mount, then `notification.created` frames from /v1/ws. 501 → 0. */
export function useUnreadNotifications(enabled: boolean): number {
  const [count, setCount] = useState(0);
  const rt = useRealtime();
  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let live = true;
    const load = () =>
      browserApi()
        .call('getUnreadNotificationCount')
        .then((r) => live && setCount(r.count))
        .catch(() => undefined);
    void load();
    // Mark-read actions on the notifications screen (A06) ask for a refresh.
    window.addEventListener('webster:notifications-changed', load);
    return () => {
      live = false;
      window.removeEventListener('webster:notifications-changed', load);
    };
  }, [enabled]);
  useEffect(() => {
    if (!rt) return;
    const off = rt.on('notification.created', (e) => setCount(e.data.unread_count));
    const offGap = rt.on('gap', () => {
      browserApi()
        .call('getUnreadNotificationCount')
        .then((r) => setCount(r.count))
        .catch(() => undefined);
    });
    return () => {
      off();
      offGap();
    };
  }, [rt]);
  return count;
}
