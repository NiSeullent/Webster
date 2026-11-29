/**
 * Report flow model (pure; tests/report.test.mjs): the `/report` route's parameters and the createReport body.
 */
import type { Schema } from '@webster/sdk';

export type ReportTargetType = Schema<'ReportTargetType'>;
export type ReportReason = Schema<'ReportReason'>;

export const REPORT_REASONS: ReadonlyArray<{ value: ReportReason; label: string }> = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate', label: 'Hate speech' },
  { value: 'violence', label: 'Violence' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'self_harm', label: 'Self-harm' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'scam', label: 'Scam or fraud' },
  { value: 'privacy', label: 'Privacy violation' },
  { value: 'intellectual_property', label: 'Intellectual property' },
  { value: 'other', label: 'Something else' },
];

/** Id prefix per report target type (docs/api/openapi.yaml id schemas). */
const PREFIX: Record<ReportTargetType, string> = {
  user: 'usr',
  site: 'sit',
  page: 'pag',
  story: 'sto',
  comment: 'cmt',
  message: 'msg',
  conversation: 'cnv',
  guestbook_entry: 'gbe',
  collection: 'col',
  business: 'biz',
  product: 'prd',
  service: 'svc',
  listing: 'lst',
  review: 'rev',
  asset: 'ast',
};

const SUBJECT: Record<ReportTargetType, string> = {
  user: 'this account',
  site: 'this site',
  page: 'this page',
  story: 'this story',
  comment: 'this comment',
  message: 'this message',
  conversation: 'this conversation',
  guestbook_entry: 'this guestbook entry',
  collection: 'this collection',
  business: 'this business',
  product: 'this product',
  service: 'this service',
  listing: 'this listing',
  review: 'this review',
  asset: 'this file',
};

export interface ReportParams {
  target_type: ReportTargetType;
  target_id: string;
  subject: string;
}

export function reportRoute(p: { target_type: ReportTargetType; target_id: string; subject?: string }): string {
  const q = new URLSearchParams({ target_type: p.target_type, target_id: p.target_id });
  if (p.subject) q.set('subject', p.subject);
  return `/report?${q.toString()}`;
}

/** Validates the route parameters; null when the target is malformed. */
export function parseReportParams(q: { target_type?: string; target_id?: string; subject?: string }): ReportParams | null {
  const t = q.target_type as ReportTargetType | undefined;
  if (!t || !Object.prototype.hasOwnProperty.call(PREFIX, t)) return null;
  if (!q.target_id || !new RegExp(`^${PREFIX[t]}_[0-9A-HJKMNP-TV-Z]{26}$`).test(q.target_id)) return null;
  const subject = q.subject?.trim().slice(0, 80) || SUBJECT[t];
  return { target_type: t, target_id: q.target_id, subject };
}

/** createReport body: `block_user` only for user reports; empty details are omitted. */
export function reportBody(target: { target_type: ReportTargetType; target_id: string }, reason: ReportReason, details: string, blockUser: boolean): Schema<'ReportCreate'> {
  const d = details.trim();
  return {
    target_type: target.target_type,
    target_id: target.target_id,
    reason,
    ...(d ? { details: d } : {}),
    ...(target.target_type === 'user' ? { block_user: blockUser } : {}),
  };
}
