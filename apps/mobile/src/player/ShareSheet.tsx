/**
 * Mobile share sheet (service UI): native share sheet (`Share` API), Copy link (expo-clipboard; a short link from
 * createShareLink when the target is typed), a QR code (getShareQr SVG rendered with react-native-svg) and Send in
 * WEBSTER (pick recent conversations or a @handle, optional note → `shareViaDm`, signed-in viewers only).
 * Mounted once by ShareSheetProvider; the PlatformHost opens it through setShareSheet.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { isApiError, type Schema } from '@webster/sdk';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import { api } from '@/lib/api';
import { API_ORIGIN } from '@/lib/config';
import { useSession } from '@/lib/session';
import { clientId, conversationTitle } from '@/features/dm';
import { Button, Text, TextField, useTokens } from '@/ui';
import { nativeShare, setShareSheet, type ShareRequest } from './host';
import { setPlayerModal } from './platform';

export function ShareSheetProvider({ children }: { children: ReactNode }) {
  const { c, radius, space } = useTokens();
  const [req, setReq] = useState<ShareRequest | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const done = useRef(false);
  const { viewer } = useSession();
  const [dm, setDm] = useState<Schema<'Conversation'>[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [handle, setHandle] = useState('');
  const [dmNote, setDmNote] = useState('');
  const [sending, setSending] = useState(false);

  const open = useCallback((r: ShareRequest) => {
    resolver.current?.(false);
    done.current = false;
    setQr(null);
    setNote(null);
    setDm(null);
    setPicked(new Set());
    setHandle('');
    setDmNote('');
    setReq(r);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  useEffect(() => {
    setShareSheet(open);
    return () => setShareSheet(null);
  }, [open]);
  // An open share sheet suppresses paging in the player behind it (viewport.md §7.3 `modal`).
  useEffect(() => setPlayerModal('share-sheet', req !== null), [req]);

  const close = () => {
    resolver.current?.(done.current);
    resolver.current = null;
    setReq(null);
  };
  const shortLink = async (channel: 'link' | 'qr' | 'native') => {
    if (!req?.target) return null;
    try {
      return await api.call('createShareLink', { body: { target_type: req.target.type, target_id: req.target.id, channel } });
    } catch {
      return null;
    }
  };

  return (
    <>
      {children}
      <Modal visible={req !== null} transparent animationType="slide" onRequestClose={close}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={close} />
        <View testID="share-sheet" style={{ backgroundColor: c.bg, padding: space.lg, gap: space.md, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
          <Text variant="title3" accessibilityRole="header">
            Share
          </Text>
          {req?.title ? <Text secondary>{req.title}</Text> : null}
          <Button
            title="Share via…"
            icon="share"
            variant="primary"
            onPress={async () => {
              if (!req) return;
              const l = await shortLink('native');
              if (await nativeShare(l?.short_url ?? req.url, req.title)) {
                done.current = true;
                close();
              }
            }}
          />
          <Button
            title="Copy link"
            icon="link"
            onPress={async () => {
              if (!req) return;
              const l = await shortLink('link');
              const text = l?.short_url ?? req.url;
              await Clipboard.setStringAsync(text);
              done.current = true;
              setNote(`Copied ${text}`);
            }}
          />
          <Button
            title="QR code"
            icon="grid"
            onPress={async () => {
              if (!req) return;
              const l = await shortLink('qr');
              const q = l ? `code=${encodeURIComponent(l.code)}` : req.target && req.target.type !== 'profile' ? `target_type=${req.target.type}&target_id=${req.target.id}` : null;
              if (!q) return setNote('No QR code for this link.');
              const res = await fetch(`${API_ORIGIN}/v1/share/qr?${q}&size=240`);
              setQr(res.ok ? await res.text() : null);
            }}
          />
          {viewer && req?.target ? (
            <Button
              title="Send in WEBSTER"
              icon="message"
              onPress={async () => {
                try {
                  const p = await api.call('listConversations', { query: { limit: 10 } });
                  setDm(p.items);
                } catch {
                  setDm([]);
                }
              }}
            />
          ) : null}
          {dm ? (
            <View testID="share-dm" style={{ gap: space.sm }}>
              <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={{ gap: 6 }}>
                {dm.map((cv) => {
                  const on = picked.has(cv.id);
                  return (
                    <Pressable
                      key={cv.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() => setPicked((x) => { const n = new Set(x); if (on) n.delete(cv.id); else n.add(cv.id); return n; })}
                      style={{ padding: 10, borderRadius: radius.md, borderWidth: 1, borderColor: on ? c.accent : c.border }}
                    >
                      <Text>{conversationTitle(cv, viewer?.id)}</Text>
                    </Pressable>
                  );
                })}
                {dm.length === 0 ? <Text secondary>No conversations yet — send to a @handle.</Text> : null}
              </ScrollView>
              <TextField label="Or a @handle" value={handle} onChangeText={setHandle} autoCapitalize="none" autoCorrect={false} />
              <TextField label="Note (optional)" value={dmNote} onChangeText={setDmNote} maxLength={500} />
              <Button
                title="Send"
                icon="send"
                variant="primary"
                loading={sending}
                disabled={picked.size === 0 && !handle.trim()}
                onPress={async () => {
                  if (!req?.target) return;
                  setSending(true);
                  try {
                    const userIds: string[] = [];
                    const h = handle.trim().replace(/^@/, '');
                    if (h) userIds.push((await api.call('getUserByHandle', { path: { handle: h } })).id);
                    await api.call('shareViaDm', {
                      body: {
                        target_type: req.target.type,
                        target_id: req.target.id,
                        client_id: clientId(),
                        ...(picked.size ? { conversation_ids: [...picked] } : {}),
                        ...(userIds.length ? { user_ids: userIds } : {}),
                        ...(dmNote.trim() ? { body: dmNote.trim() } : {}),
                      },
                    });
                    done.current = true;
                    setDm(null);
                    setNote('Sent');
                  } catch (e) {
                    setNote(isApiError(e) ? e.message : 'Couldn’t send. Try again.');
                  } finally {
                    setSending(false);
                  }
                }}
              />
            </View>
          ) : null}
          {qr ? (
            <View accessibilityLabel="QR code" style={{ alignSelf: 'center', backgroundColor: '#fff', padding: 8, borderRadius: radius.md }}>
              <SvgXml xml={qr} width={220} height={220} />
            </View>
          ) : null}
          {note ? <Text secondary>{note}</Text> : null}
          <Button title="Done" variant="ghost" onPress={close} />
        </View>
      </Modal>
    </>
  );
}
