'use client';
/**
 * Viewer preferences of the player kept on this device (like the service theme): "Single-key shortcuts" — j / k move
 * between sites in the Feed (viewport.md V-4.10). WCAG 2.1.4 requires a way to turn character-key shortcuts off;
 * Arrow keys, Page Up / Page Down and Space keep working either way. On by default.
 */
import { useSyncExternalStore } from 'react';
import { Switch } from '@/ui';

export const SINGLE_KEY_PREF = 'wv:pref:single-key-shortcuts';

const listeners = new Set<() => void>();

export function getSingleKeyShortcuts(): boolean {
  try {
    return window.localStorage.getItem(SINGLE_KEY_PREF) !== 'off';
  } catch {
    return true;
  }
}

export function setSingleKeyShortcuts(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(SINGLE_KEY_PREF);
    else window.localStorage.setItem(SINGLE_KEY_PREF, 'off');
  } catch {
    /* storage unavailable: the switch still applies to this page */
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SINGLE_KEY_PREF) l();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

/** The current preference (true on the server render). */
export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(subscribe, getSingleKeyShortcuts, () => true);
}

/** The switch mounted in Settings → Appearance. */
export function SingleKeyShortcutsSetting() {
  const on = useSingleKeyShortcuts();
  return (
    <Switch
      label="Single-key shortcuts"
      description="Press j and k to move between sites in the Feed. Arrow keys and Page Up / Page Down always work."
      checked={on}
      onChange={setSingleKeyShortcuts}
    />
  );
}
