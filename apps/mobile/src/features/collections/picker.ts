/**
 * Collection-picker promise resolution (pure; tests/collection-picker.test.mjs). `host.pickCollection` (player)
 * begins a request and pushes the picker screen (`/collections/pick?req=<token>`); the screen resolves the token with
 * the chosen collection id, or with null when it unmounts without a choice. One request is pending at a time: a new
 * request resolves the previous one with null. Each token settles exactly once.
 */
export interface PickerBroker {
  begin(): { token: string; promise: Promise<string | null> };
  /** Settles the request if `token` is the pending one. Returns true when it did. */
  resolve(token: string, collectionId: string | null): boolean;
  pending(): string | null;
}

const COLLECTION_ID = /^col_[0-9A-HJKMNP-TV-Z]{26}$/;

export function createPickerBroker(): PickerBroker {
  let seq = 0;
  let current: { token: string; settle: (v: string | null) => void } | null = null;
  const broker: PickerBroker = {
    begin() {
      if (current) broker.resolve(current.token, null);
      const token = `p${++seq}`;
      const promise = new Promise<string | null>((settle) => {
        current = { token, settle };
      });
      return { token, promise };
    },
    resolve(token, collectionId) {
      if (!current || current.token !== token) return false;
      const { settle } = current;
      current = null;
      settle(collectionId && COLLECTION_ID.test(collectionId) ? collectionId : null);
      return true;
    },
    pending: () => current?.token ?? null,
  };
  return broker;
}

/** The app-wide broker shared by the player host and the picker screen. */
export const collectionPicker = createPickerBroker();

/** Route of the picker screen. Without `req` the screen adds the target to the chosen collection itself. */
export function pickerRoute(target: { target_type: string; target_id: string }, req?: string): string {
  const q = new URLSearchParams({ target_type: target.target_type, target_id: target.target_id });
  if (req) q.set('req', req);
  return `/collections/pick?${q.toString()}`;
}
