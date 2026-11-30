/**
 * Device integrations of the native player shell (A3.14): persistent storage (AsyncStorage) for scroll positions and
 * player preferences, haptics (V-8.5: iOS light impact, Android CLOCK_TICK via expo-haptics), the modal state that
 * suppresses paging while a player sheet is open (viewport.md §7.3 `modal`), the OS memory warning (V-10.6) and the
 * hooks SitePlayer reads them through.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import type { StorageLike } from '@webster/viewport';
import { appearanceSource } from './appearance';
import { dataSaverPreference } from './prefs';
import { createPersistentScrollStorage } from './scrollStorage';

// ---- persistence ----------------------------------------------------------------------------------------------

let persisted: { storage: StorageLike; ready: Promise<void>; done: boolean } | null = null;

/** The app-wide persistent scroll storage (wv:scroll:*, 24 h TTL); also hydrates the player preferences. */
export function playerStorage(): { storage: StorageLike; ready: Promise<void>; done: boolean } {
  if (!persisted) {
    const p = createPersistentScrollStorage(AsyncStorage);
    const ready = Promise.all([p.ready, dataSaverPreference.attach(AsyncStorage)]).then(() => {
      if (persisted) persisted.done = true;
    });
    persisted = { storage: p.storage, ready, done: false };
  }
  return persisted;
}

/** True once the persisted scroll positions are loaded (mount the viewport after that so it can restore). */
export function usePlayerStorageReady(): boolean {
  const ps = playerStorage();
  const [ready, setReady] = useState(ps.done);
  useEffect(() => {
    let live = true;
    void ps.ready.then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [ps]);
  return ready;
}

// ---- haptics ----------------------------------------------------------------------------------------------------

export function playHaptic(_kind: 'armed' | 'commit'): void {
  const p = Platform.OS === 'android' ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  void p.catch(() => undefined);
}

// ---- modal state -------------------------------------------------------------------------------------------------

const modals = new Set<string>();
const modalListeners = new Set<() => void>();

/** A player sheet (share sheet, More menu) opened or closed. */
export function setPlayerModal(key: string, open: boolean): void {
  if (open === modals.has(key)) return;
  if (open) modals.add(key);
  else modals.delete(key);
  for (const l of [...modalListeners]) l();
}

export function usePlayerModal(): boolean {
  return useSyncExternalStore(
    (fn) => {
      modalListeners.add(fn);
      return () => modalListeners.delete(fn);
    },
    () => modals.size > 0,
  );
}

// ---- preferences and appearance ----------------------------------------------------------------------------------

export function useDataSaver(): boolean {
  return useSyncExternalStore(dataSaverPreference.subscribe, dataSaverPreference.get);
}

/** Bumps whenever the OS appearance changes (text scale, colour scheme, reduced motion). */
export function useAppearanceVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => appearanceSource().subscribe(() => setV((n) => n + 1)), []);
  return v;
}

// ---- memory ------------------------------------------------------------------------------------------------------

/** OS memory warnings (AppState `memoryWarning`): low for two minutes after the last warning. */
export function useLowMemory(onWarning?: () => void, onRecovered?: () => void, holdMs = 120_000): boolean {
  const [low, setLow] = useState(false);
  const cb = useRef({ onWarning, onRecovered });
  cb.current = { onWarning, onRecovered };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('memoryWarning', () => {
      setLow(true);
      cb.current.onWarning?.();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLow(false);
        cb.current.onRecovered?.();
      }, holdMs);
    });
    return () => {
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [holdMs]);
  return low;
}
