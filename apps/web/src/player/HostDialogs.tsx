'use client';
/**
 * Promise-based service-UI dialogs that the web PlatformHost needs (design.md D-2.3: sites can open them through
 * platform actions but never style them): confirmation, link-safety interstitial, collection picker, booking sheet.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ExternalUrlInfo } from '@webster/sdk/platform-host';
import { Button, Input, List, ListRow, Sheet, TextArea } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { QueryState } from '@/lib/api/QueryState';

type Pending =
  | { kind: 'confirm'; title: string; body?: string; confirmLabel: string; danger?: boolean; resolve: (v: boolean) => void }
  | { kind: 'external'; info: ExternalUrlInfo; resolve: (v: boolean) => void }
  | { kind: 'collection'; resolve: (v: string | null) => void }
  | { kind: 'booking'; slot?: string; note?: string; resolve: (v: { slot?: string; note?: string } | null) => void };

export interface HostDialogs {
  confirm(opts: { title: string; body?: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  confirmExternalUrl(info: ExternalUrlInfo): Promise<boolean>;
  pickCollection(): Promise<string | null>;
  confirmBooking(req: { slot?: string; note?: string }): Promise<{ slot?: string; note?: string } | null>;
}

const Ctx = createContext<HostDialogs | null>(null);

function CollectionPicker({ onPick }: { onPick: (id: string) => void }) {
  const list = useCursorList('listMyCollections');
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" empty={list.items.length === 0} emptyState={{ icon: 'collection', title: 'No collections yet', description: 'Create one in Collections first.' }}>
      <List label="Your collections">
        {list.items.map((c) => (
          <ListRow key={c.id} icon="collection" title={c.title} subtitle={`${c.item_count} items`} onClick={() => onPick(c.id)} chevron={false} />
        ))}
      </List>
    </QueryState>
  );
}

function BookingForm({ initial, onSubmit }: { initial: { slot?: string; note?: string }; onSubmit: (v: { slot?: string; note?: string }) => void }) {
  const [slot, setSlot] = useState(initial.slot ? initial.slot.slice(0, 16) : '');
  const [note, setNote] = useState(initial.note ?? '');
  return (
    <form
      id="host-booking"
      style={{ display: 'grid', gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        const out: { slot?: string; note?: string } = {};
        if (slot) out.slot = new Date(slot).toISOString();
        if (note.trim()) out.note = note.trim().slice(0, 500);
        onSubmit(out);
      }}
    >
      <Input label="Preferred time" type="datetime-local" value={slot} onChange={(e) => setSlot(e.target.value)} hint="Leave empty to ask the business to propose a time." />
      <TextArea label="Note (optional)" maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
    </form>
  );
}

export function HostDialogsProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const ref = useRef<Pending | null>(null);
  ref.current = pending;

  const open = useCallback(<T,>(make: (resolve: (v: T) => void) => Pending) => {
    return new Promise<T>((resolve) => {
      // A newer dialog cancels an older one.
      const prev = ref.current;
      if (prev) (prev.resolve as (v: unknown) => void)(prev.kind === 'confirm' || prev.kind === 'external' ? false : null);
      setPending(make((v) => {
        setPending(null);
        resolve(v);
      }));
    });
  }, []);

  const api = useMemo<HostDialogs>(
    () => ({
      confirm: (o) => open<boolean>((resolve) => ({ kind: 'confirm', title: o.title, body: o.body, confirmLabel: o.confirmLabel ?? 'Continue', danger: o.danger, resolve })),
      confirmExternalUrl: (info) => open<boolean>((resolve) => ({ kind: 'external', info, resolve })),
      pickCollection: () => open<string | null>((resolve) => ({ kind: 'collection', resolve })),
      confirmBooking: (req) => open<{ slot?: string; note?: string } | null>((resolve) => ({ kind: 'booking', ...req, resolve })),
    }),
    [open],
  );

  const cancel = () => {
    if (!pending) return;
    (pending.resolve as (v: unknown) => void)(pending.kind === 'confirm' || pending.kind === 'external' ? false : null);
  };

  return (
    <Ctx.Provider value={api}>
      {children}
      <Sheet
        open={pending?.kind === 'confirm'}
        onClose={cancel}
        variant="dialog"
        title={pending?.kind === 'confirm' ? pending.title : ''}
        description={pending?.kind === 'confirm' ? pending.body : undefined}
        actions={
          pending?.kind === 'confirm' ? (
            <>
              <Button onClick={cancel}>Cancel</Button>
              <Button variant={pending.danger ? 'danger' : 'primary'} onClick={() => pending.resolve(true)}>
                {pending.confirmLabel}
              </Button>
            </>
          ) : undefined
        }
      >
        {null}
      </Sheet>
      <Sheet
        open={pending?.kind === 'external'}
        onClose={cancel}
        variant="dialog"
        title="You’re leaving WEBSTER"
        actions={
          pending?.kind === 'external' ? (
            <>
              <Button onClick={cancel}>취소 / Cancel</Button>
              <Button variant="primary" onClick={() => pending.resolve(true)}>
                계속 / Continue
              </Button>
            </>
          ) : undefined
        }
      >
        {pending?.kind === 'external' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <strong style={{ fontSize: 'var(--wui-type-title2-size)', overflowWrap: 'anywhere' }}>{pending.info.registrableDomain || pending.info.scheme}</strong>
            <code style={{ color: 'var(--wui-color-text-secondary)', overflowWrap: 'anywhere' }}>{pending.info.url}</code>
            {pending.info.insecure && <p style={{ margin: 0, color: 'var(--wui-color-warning)', fontWeight: 600 }}>Not secure: this page doesn’t use HTTPS.</p>}
          </div>
        )}
      </Sheet>
      <Sheet open={pending?.kind === 'collection'} onClose={cancel} title="Add to collection">
        {pending?.kind === 'collection' && <CollectionPicker onPick={(id) => pending.resolve(id)} />}
      </Sheet>
      <Sheet
        open={pending?.kind === 'booking'}
        onClose={cancel}
        title="Request a booking"
        description="The business confirms your request."
        actions={
          <>
            <Button onClick={cancel}>Cancel</Button>
            <Button variant="primary" type="submit" form="host-booking">
              Request
            </Button>
          </>
        }
      >
        {pending?.kind === 'booking' && <BookingForm initial={pending} onSubmit={(v) => pending.resolve(v)} />}
      </Sheet>
    </Ctx.Provider>
  );
}

export function useHostDialogs(): HostDialogs {
  const v = useContext(Ctx);
  if (!v) throw new Error('useHostDialogs must be used inside <HostDialogsProvider>');
  return v;
}
