'use client';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, Sheet, Switch, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useMutation } from '@/lib/api/hooks';
import { errorMessage } from '@/lib/api/QueryState';
import s from './report.module.css';

const REASONS: ReadonlyArray<{ value: Schema<'ReportReason'>; label: string }> = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate', label: 'Hate speech' },
  { value: 'violence', label: 'Violence' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'scam', label: 'Scam or fraud' },
  { value: 'privacy', label: 'Privacy violation' },
  { value: 'other', label: 'Something else' },
];

export interface ReportSheetProps {
  open: boolean;
  onClose: () => void;
  target: { target_type: Schema<'ReportTargetType'>; target_id: string };
  /** What is being reported, for the title ("@jane", "this site"). */
  subject: string;
}

/** Report anything (createReport). Used by profiles now; Stage B reuses it for sites, comments, messages… */
export function ReportSheet({ open, onClose, target, subject }: ReportSheetProps) {
  const [reason, setReason] = useState<Schema<'ReportReason'> | null>(null);
  const [details, setDetails] = useState('');
  const [blockUser, setBlockUser] = useState(false);
  const toast = useToast();
  const m = useMutation((body: Schema<'ReportCreate'>) => browserApi().call('createReport', { body }));
  async function submit() {
    if (!reason) return;
    const body: Schema<'ReportCreate'> = { ...target, reason, ...(details.trim() ? { details: details.trim() } : {}), ...(target.target_type === 'user' ? { block_user: blockUser } : {}) };
    const r = await m.run(body);
    if (r) {
      toast({ message: 'Thanks — we’ll review your report.', tone: 'success' });
      onClose();
    }
  }
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Report ${subject}`}
      description="Reports are confidential."
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" onClick={submit} disabled={!reason} loading={m.pending}>
            Report
          </Button>
        </>
      }
    >
      <fieldset className={s.reasons}>
        <legend className={s.legend}>Reason</legend>
        {REASONS.map((r) => (
          <label key={r.value} className={s.reason}>
            <input type="radio" name="reason" value={r.value} checked={reason === r.value} onChange={() => setReason(r.value)} />
            {r.label}
          </label>
        ))}
      </fieldset>
      <TextArea label="Details (optional)" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} rows={3} />
      {target.target_type === 'user' && <Switch label="Also block this account" checked={blockUser} onChange={setBlockUser} />}
      {m.error ? <p role="alert" className={s.error}>{errorMessage(m.error)}</p> : null}
    </Sheet>
  );
}
