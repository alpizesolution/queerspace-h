import type { AdminReport } from '../services/adminInboxService.ts';

/**
 * Reports about the same Echo or the same reply are one moderation case: five members reporting one reply is one thing to
 * decide, not five. Every report stays its own document (nothing is merged in the database); this only decides what the
 * Admin list shows together. Reports about members, messages and anything else are never merged.
 */
export interface ReportGroup {
  /** The newest report: what the case shows as its date and what Ban Member is tied to. */
  primary: AdminReport;
  /** Every report in the case, newest first. */
  reports: AdminReport[];
  /** Each distinct reason with how many reports gave it, most common first. */
  reasons: { text: string; count: number }[];
}

export const isEchoReport = (r: Pick<AdminReport, 'targetType' | 'reason'>): boolean => r.targetType === 'post' && r.reason.startsWith('Unsaid:');
export const isReplyReport = (r: Pick<AdminReport, 'targetType' | 'reason'>): boolean => r.targetType === 'post' && r.reason.startsWith('Unsaid reply:');

const cleanReason = (reason: string) => reason.replace(/^Unsaid( reply)?:\s*/, '').trim();

/** Groups echo and reply reports by what they point at, keeping the order the reports came in (first case first). */
export function groupReports(reports: readonly AdminReport[]): ReportGroup[] {
  const groups = new Map<string, AdminReport[]>();
  reports.forEach((r, i) => {
    const mergeable = (isEchoReport(r) || isReplyReport(r)) && r.targetId;
    // An Echo and a reply never share a case, even if an id were ever reused.
    const key = mergeable ? `${isReplyReport(r) ? 'reply' : 'echo'}:${r.targetId}` : `single:${r.id || i}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  });
  return [...groups.values()].map((list) => {
    const sorted = [...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    const counts = new Map<string, number>();
    sorted.forEach((r) => counts.set(cleanReason(r.reason), (counts.get(cleanReason(r.reason)) ?? 0) + 1));
    return {
      primary: sorted[0],
      reports: sorted,
      reasons: [...counts.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count),
    };
  });
}
