/**
 * Which Echo, or reply to one, a report is about. Echo reports are `post` reports whose reason starts "Unsaid:" (a post;
 * the id is the post's) or "Unsaid reply:" (a reply; the id is "postId/replyId"). See services/unsaidService.ts.
 */
export interface EchoReportTarget {
  postId: string;
  /** Set when the report is about a reply. */
  replyId: string | null;
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Null for other reports, and for ids that could not name a document (a reporter writes both fields). */
export function echoReportTarget(report: { targetType: string; targetId: string; reason: string }): EchoReportTarget | null {
  if (report.targetType !== 'post') return null;
  const isReply = report.reason.startsWith('Unsaid reply:');
  if (!isReply && !report.reason.startsWith('Unsaid:')) return null;
  const parts = report.targetId.split('/');
  if (parts.length !== (isReply ? 2 : 1) || !parts.every((part) => ID.test(part))) return null;
  return { postId: parts[0], replyId: isReply ? parts[1] : null };
}
