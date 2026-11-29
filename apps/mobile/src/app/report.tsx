import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Button, EmptyState, List, notify, Screen, SwitchRow, Text, TextField, errorText, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { parseReportParams, REPORT_REASONS, reportBody, type ReportReason } from '@/features/report/model';

/**
 * `/report?target_type=&target_id=&subject=` (G4 Report, A9.6): report a user, site, page, story, comment, guestbook
 * entry, collection… with a reason and optional details (createReport). For users the reporter can also block the
 * account (`block_user`). Entry points: profile "More", comments, guestbook entries, stories, the player.
 */
export default function ReportRoute() {
  const { c } = useTokens();
  const q = useLocalSearchParams<{ target_type?: string; target_id?: string; subject?: string }>();
  const target = parseReportParams(q);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [block, setBlock] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!target) {
    return (
      <Screen>
        <EmptyState icon="flag" title="Nothing to report" description="Open Report from a profile, a comment or a site." />
      </Screen>
    );
  }
  return (
    <Screen title={`Report ${target.subject}`} subtitle="Reports are confidential. The person you report isn’t told who reported them.">
      <View accessibilityRole="radiogroup" accessibilityLabel="Reason">
        <List>
          {REPORT_REASONS.map((r) => (
            <Pressable
              key={r.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: reason === r.value }}
              onPress={() => setReason(r.value)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16, backgroundColor: pressed ? c.surface : c.bgElevated })}
            >
              <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: reason === r.value ? c.accent : c.borderStrong, alignItems: 'center', justifyContent: 'center' }}>
                {reason === r.value ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent }} /> : null}
              </View>
              <Text>{r.label}</Text>
            </Pressable>
          ))}
        </List>
      </View>
      <TextField label="Details (optional)" value={details} onChangeText={setDetails} multiline maxLength={1000} error={error} />
      {target.target_type === 'user' ? <SwitchRow label="Also block this account" value={block} onChange={setBlock} /> : null}
      <Button
        title="Report"
        variant="danger"
        icon="flag"
        loading={pending}
        disabled={!reason}
        onPress={async () => {
          if (!reason) return;
          setPending(true);
          setError(null);
          try {
            await api.call('createReport', { body: reportBody(target, reason, details, block) });
            notify('Thanks — we’ll review your report.');
            if (router.canGoBack()) router.back();
            else router.replace('/');
          } catch (e) {
            setError(errorText(e));
          } finally {
            setPending(false);
          }
        }}
      />
    </Screen>
  );
}
