/**
 * Mobile share sheet (service UI): native share sheet (`Share` API), Copy link (expo-clipboard; a short link from
 * createShareLink when the target is typed), and a QR code (getShareQr SVG rendered with react-native-svg).
 * Mounted once by ShareSheetProvider; the PlatformHost opens it through setShareSheet.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import { api } from '@/lib/api';
import { API_ORIGIN } from '@/lib/config';
import { Button, Text, useTokens } from '@/ui';
import { nativeShare, setShareSheet, type ShareRequest } from './host';

export function ShareSheetProvider({ children }: { children: ReactNode }) {
  const { c, radius, space } = useTokens();
  const [req, setReq] = useState<ShareRequest | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const done = useRef(false);

  const open = useCallback((r: ShareRequest) => {
    resolver.current?.(false);
    done.current = false;
    setQr(null);
    setNote(null);
    setReq(r);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  useEffect(() => {
    setShareSheet(open);
    return () => setShareSheet(null);
  }, [open]);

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
