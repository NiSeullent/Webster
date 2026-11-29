/**
 * The player's More menu (A9.6.report, V-10.6): Report the site, the current page or the story (pushes the report
 * screen `/report?target_type=…&target_id=…`), and the Data saver switch (no next-site or image prefetch). While it is
 * open the viewport does not page (modal suppression).
 */
import { useEffect } from 'react';
import { Modal, Pressable, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { Text, useTokens } from '@/ui';
import { dataSaverPreference } from './prefs';
import { setPlayerModal, useDataSaver } from './platform';

export interface ReportTarget {
  type: 'site' | 'page' | 'story';
  id: string;
  label: string;
}

export function reportPath(t: Pick<ReportTarget, 'type' | 'id'>): string {
  return `/report?target_type=${t.type}&target_id=${encodeURIComponent(t.id)}`;
}

export function PlayerMenu({ open, onClose, targets }: { open: boolean; onClose: () => void; targets: ReportTarget[] }) {
  const { c, radius, space } = useTokens();
  const dataSaver = useDataSaver();
  useEffect(() => {
    setPlayerModal('player-menu', open);
    return () => setPlayerModal('player-menu', false);
  }, [open]);
  const Row = ({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ minHeight: 48, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: pressed ? c.surface : 'transparent' })}>
      <Text style={{ color: danger ? c.danger : c.text, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={onClose} />
      <View testID="player-menu" accessibilityViewIsModal style={{ backgroundColor: c.bg, padding: space.lg, gap: space.xs, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
        {targets.map((t) => (
          <Row
            key={`${t.type}:${t.id}`}
            label={t.label}
            danger
            onPress={() => {
              onClose();
              router.push(reportPath(t) as never);
            }}
          />
        ))}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, paddingHorizontal: space.md }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '600' }}>Data saver</Text>
            <Text variant="footnote" secondary>
              Don’t preload the next site
            </Text>
          </View>
          <Switch accessibilityLabel="Data saver" value={dataSaver} onValueChange={(v) => dataSaverPreference.set(v)} />
        </View>
        <Row label="Cancel" onPress={onClose} />
      </View>
    </Modal>
  );
}
