import React, { useEffect, useMemo, useState } from 'react';
import { Ban } from 'lucide-react';
import type { AdminReport } from '../services/adminInboxService.ts';
import { loadReportedEcho, removeReply, type ReportedEchoContent } from '../services/adminService.ts';
import { echoReportTarget } from '../utils/echoReport.ts';
import { groupReports, isReplyReport } from '../utils/reportGroups.ts';
import { BanMemberModal, type ModerationOutcome } from './BanMemberModal.tsx';
import { ReportedEcho } from './ReportedEcho.tsx';

interface Props {
  /** Every report, or undefined while they load. */
  reports: AdminReport[] | null | undefined;
  onConfirm: (c: { title: string; message: string; confirmLabel: string; run: () => Promise<void> }) => void;
  onGoToReports: () => void;
}

/**
 * Echo replies have no flag counter (a post does), so a reported reply never shows under "Flagged on Unsaid". Reports are how
 * a reply reaches a moderator, so this lists the replies that still have open reports, one case per reply, kept apart from
 * Echoes. Nothing here is decided by how many reports a reply has: banning its author is always an explicit choice.
 */
export const ReportedReplies: React.FC<Props> = ({ reports, onConfirm, onGoToReports }) => {
  const [content, setContent] = useState<Record<string, ReportedEchoContent | null | undefined>>({});
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [ban, setBan] = useState<{ postId: string; replyId: string; reportId: string; reportCount: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const cases = useMemo(
    () => groupReports((reports ?? []).filter((r) => isReplyReport(r) && (r.status === 'open' || r.status === 'reviewing'))),
    [reports]
  );
  const keyOf = (r: AdminReport) => r.targetId;

  useEffect(() => {
    cases.forEach(({ primary }) => {
      const target = echoReportTarget(primary);
      const key = keyOf(primary);
      if (!target || key in content) return;
      setContent((prev) => ({ ...prev, [key]: undefined }));
      loadReportedEcho(target)
        .then((found) => setContent((prev) => ({ ...prev, [key]: found })))
        .catch(() => setContent((prev) => ({ ...prev, [key]: null })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cases.map((c) => c.primary.id).join()]);

  const onBanDone = (outcome: ModerationOutcome) => {
    if (ban && outcome.replyRemoved) setRemoved((prev) => new Set(prev).add(`${ban.postId}/${ban.replyId}`));
    setBan(null);
    setNotice(outcome.message);
  };

  return (
    <section>
      <h2 className="text-[length:calc(15px_*_var(--fs,1))] font-semibold mb-1">Reported Echo replies</h2>
      <p className="text-[length:calc(13px_*_var(--fs,1))] text-muted mb-3">
        Replies can’t be flagged, only reported. Open reports are grouped here, one case per reply. Resolve or dismiss them under{' '}
        <button onClick={onGoToReports} className="font-semibold text-berry underline underline-offset-4">
          Reports
        </button>
        .
      </p>
      {notice && (
        <p role="status" className="mb-3 text-[length:calc(13px_*_var(--fs,1))] text-berry">
          {notice}
        </p>
      )}
      {!reports ? null : cases.length === 0 ? (
        <p className="card p-4 text-[length:calc(13px_*_var(--fs,1))] text-muted">No reported replies waiting.</p>
      ) : (
        <ul className="space-y-3">
          {cases.map(({ primary, reports: caseReports, reasons }) => {
            const target = echoReportTarget(primary);
            if (!target?.replyId) return null;
            const key = keyOf(primary);
            const found: ReportedEchoContent | null | undefined = removed.has(key) ? { status: 'gone' } : content[key];
            return (
              <li key={key} className="card p-4" data-testid="reported-reply">
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="tag !text-danger">Echo reply</span>
                  <span className="text-[length:calc(12px_*_var(--fs,1))] font-medium text-danger">
                    {caseReports.length} {caseReports.length === 1 ? 'report' : 'reports'}
                  </span>
                </div>
                <ul className="text-[length:calc(15px_*_var(--fs,1))] text-fg" aria-label="Reasons given">
                  {reasons.map((reason) => (
                    <li key={reason.text}>
                      {reason.text} · {reason.count} {reason.count === 1 ? 'report' : 'reports'}
                    </li>
                  ))}
                </ul>
                <ReportedEcho
                  isReply
                  content={found}
                  onRetry={() => setContent((prev) => ({ ...prev, [key]: undefined }))}
                  onRemove={() =>
                    onConfirm({
                      title: 'Remove this reply?',
                      message: 'It disappears for everyone right away. The reports stay until you resolve them.',
                      confirmLabel: 'Remove',
                      run: async () => {
                        await removeReply(target.postId, target.replyId!);
                        setRemoved((prev) => new Set(prev).add(key));
                      },
                    })
                  }
                />
                <div className="flex flex-wrap gap-2 mt-3" role="group" aria-label="Moderate this reply's author">
                  <button
                    onClick={() => {
                      setNotice(null);
                      setBan({ postId: target.postId, replyId: target.replyId!, reportId: primary.id, reportCount: caseReports.length });
                    }}
                    className="btn btn-secondary btn-sm !text-danger !border-danger/40"
                  >
                    <Ban className="w-4 h-4" /> Ban Member
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {ban && (
        <BanMemberModal
          mode="ban"
          target={{ postId: ban.postId, replyId: ban.replyId }}
          source="reply_report"
          reportId={ban.reportId}
          reportCount={ban.reportCount}
          onClose={() => setBan(null)}
          onDone={onBanDone}
        />
      )}
    </section>
  );
};

