/**
 * The player's More menu (A9.6.report, V-10.6): Report the story, the site or the current page, and the Data saver
 * switch (no next-site or image prefetch). While it is open the viewport does not page (modal suppression).
 *
 * Report pushes the `/report` screen when the root navigator has that route (src/player/report.ts); otherwise it
 * shows a reason list here and sends createReport itself, so the menu never leads to +not-found. Signed-out viewers
 * are sent to sign in.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, Switch, View } from 'react-native';
import { router, useRootNavigationState } from 'expo-router';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Text, useTokens } from '@/ui';
import { dataSaverPreference } from './prefs';
import { setPlayerModal, useDataSaver } from './platform';
import { PLAYER_REPORT_REASONS, createPlayerReporter, reportAction, reportPath, type ReportApi, type ReportReason, type ReportTarget } from './report';

export { reportPath, type ReportTarget } from './report';

type Step = { kind: 'menu' } | { kind: 'reasons'; target: ReportTarget } | { kind: 'sent' };

export function PlayerMenu({ open, onClose, targets }: { open: boolean; onClose: () => void; targets: ReportTarget[] }) {
  const { c, radius, space } = useTokens();
  const dataSaver = useDataSaver();
  const { status } = useSession();
  const routeNames = useRootNavigationState()?.routeNames as readonly string[] | undefined;
  const reporter = useMemo(() => createPlayerReporter(api as unknown as ReportApi), []);
  const [step, setStep] = useState<Step>({ kind: 'menu' });
  const [pending, setPending] = useState<ReportReason | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPlayerModal('player-menu', open);
    if (!open) {
      setStep({ kind: 'menu' });
      setError(null);
      setPending(null);
    }
    return () => setPlayerModal('player-menu', false);
  }, [open]);

  const Row = ({ label, onPress, danger, busy }: { label: string; onPress: () => void; danger?: boolean; busy?: boolean }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy, disabled: pending !== null }}
      disabled={pending !== null}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: pressed ? c.surface : 'transparent' })}
    >
      <Text style={{ color: danger ? c.danger : c.text, fontWeight: '600' }}>{label}</Text>
      {busy ? <ActivityIndicator color={c.textSecondary} /> : null}
    </Pressable>
  );

  const report = (t: ReportTarget) => {
    const action = reportAction({ routeNames, signedIn: status === 'signedIn' });
    if (action === 'inline') {
      setStep({ kind: 'reasons', target: t });
      return;
    }
    onClose();
    router.push((action === 'route' ? reportPath(t) : '/login') as never);
  };

  const send = async (target: ReportTarget, reason: ReportReason) => {
    setPending(reason);
    setError(null);
    const r = await reporter.submit(target, reason, '');
    setPending(null);
    if (r.ok) setStep({ kind: 'sent' });
    else setError(r.error);
  };

  let body: ReactNode;
  if (step.kind === 'reasons') {
    const target = step.target;
    body = (
      <>
        <Text accessibilityRole="header" style={{ fontWeight: '700' }}>
          {`Why are you reporting ${target.subject ?? `this ${target.type}`}?`}
        </Text>
        <Text variant="footnote" secondary>
          Reports are confidential.
        </Text>
        {PLAYER_REPORT_REASONS.map((r) => (
          <Row key={r.value} label={r.label} busy={pending === r.value} onPress={() => void send(target, r.value)} />
        ))}
        {error ? (
          <Text accessibilityRole="alert" style={{ color: c.danger }}>
            {error}
          </Text>
        ) : null}
        <Row label="Back" onPress={() => setStep({ kind: 'menu' })} />
      </>
    );
  } else if (step.kind === 'sent') {
    body = (
      <>
        <Text accessibilityRole="alert" style={{ fontWeight: '700' }}>
          Thanks — we’ll review your report.
        </Text>
        <Row label="Done" onPress={onClose} />
      </>
    );
  } else {
    body = (
      <>
        {targets.map((t) => (
          <Row key={`${t.type}:${t.id}`} label={t.label} danger onPress={() => report(t)} />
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
      </>
    );
  }

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={step.kind === 'reasons' ? () => setStep({ kind: 'menu' }) : onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={onClose} />
      <View testID="player-menu" accessibilityViewIsModal style={{ backgroundColor: c.bg, padding: space.lg, gap: space.xs, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
        {body}
      </View>
    </Modal>
  );
}
