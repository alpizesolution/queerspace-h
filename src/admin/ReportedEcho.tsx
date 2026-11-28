import React from 'react';
import { Trash2 } from 'lucide-react';
import type { ReportedEchoContent } from '../services/adminService.ts';
import { UNSAID_HIDE_AT_FLAGS } from '../services/unsaidService.ts';
import { kindInfo, toUnsaidKind } from '../utils/echoKinds.ts';
import { echoTagClass } from '../components/EchoCategories.tsx';

const note = 'mt-3 text-[length:calc(13px_*_var(--fs,1))] text-subtle';
const words = 'font-serif leading-relaxed whitespace-pre-wrap break-words';

/** What a report points at: the Echo, or the reply with its Echo for context, and a way to remove the reported one. */
export const ReportedEcho: React.FC<{
  isReply: boolean;
  /** Undefined while loading, null when it could not be read. */
  content: ReportedEchoContent | null | undefined;
  onRetry: () => void;
  onRemove: () => void;
}> = ({ isReply, content, onRetry, onRemove }) => {
  if (content === undefined) return <p className={note}>Loading the reported {isReply ? 'reply' : 'Echo'}…</p>;
  if (content === null) {
    return (
      <p role="alert" className={note}>
        Couldn’t load the reported {isReply ? 'reply' : 'Echo'}.{' '}
        <button onClick={onRetry} className="font-semibold text-berry underline underline-offset-4">
          Try again
        </button>
      </p>
    );
  }
  if (content.status === 'gone') return <p className={note}>This {isReply ? 'reply' : 'Echo'} has already been removed.</p>;

  const info = kindInfo(toUnsaidKind(content.kind));
  return (
    <figure aria-label={isReply ? 'Reported reply' : 'Reported Echo'} className="mt-3 rounded-xl border border-line bg-ink/40 p-3">
      <figcaption className="flex flex-wrap items-center gap-2">
        <span className={`tag ${echoTagClass(toUnsaidKind(content.kind))}`}>
          {info.emoji} {info.label}
        </span>
        {content.flags > 0 && (
          <span className={`text-[length:calc(12px_*_var(--fs,1))] ${content.flags >= UNSAID_HIDE_AT_FLAGS ? 'text-danger' : 'text-subtle'}`}>
            Echo: {content.flags} {content.flags === 1 ? 'flag' : 'flags'}
            {content.flags >= UNSAID_HIDE_AT_FLAGS ? ' · hidden' : ''}
          </span>
        )}
      </figcaption>
      <p className={`${words} mt-2 ${isReply ? 'text-[length:calc(14px_*_var(--fs,1))] text-muted' : 'text-[length:calc(17px_*_var(--fs,1))] text-fg'}`}>
        {content.text}
      </p>
      {content.reply !== null && (
        <blockquote className="mt-2 border-l-2 border-danger/60 pl-3">
          <p className="text-[length:calc(12px_*_var(--fs,1))] font-medium text-danger">Reported reply</p>
          <p className={`${words} text-[length:calc(16px_*_var(--fs,1))] text-fg`}>{content.reply}</p>
        </blockquote>
      )}
      <button onClick={onRemove} className="btn btn-danger btn-sm mt-3">
        <Trash2 className="w-4 h-4" /> Remove {isReply ? 'reply' : 'Echo'}
      </button>
    </figure>
  );
};
