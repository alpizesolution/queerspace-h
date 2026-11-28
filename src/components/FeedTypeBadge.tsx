import React from 'react';
import { MessagesSquare, Users } from 'lucide-react';
import type { PostKind } from '../utils/postIntent.ts';

const KINDS = {
  lookingFor: { label: 'Looking For', Icon: Users, tone: 'border-berry/40 bg-berry/10 text-berry' },
  community: { label: 'Community', Icon: MessagesSquare, tone: 'border-line bg-ink/50 text-fg' },
} as const;

/** Which board a card comes from. Shown only in the All tab, where both kinds are mixed. */
export const FeedTypeBadge: React.FC<{ kind: PostKind }> = ({ kind }) => {
  const { label, Icon, tone } = KINDS[kind];
  return (
    <p className="mb-2.5">
      <span className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[length:calc(11px_*_var(--fs,1))] font-semibold uppercase tracking-wider ${tone}`}>
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        {label}
      </span>
    </p>
  );
};
