import React from 'react';
import type { PurityResult } from '../utils/purityResult.ts';

export const PurityScoreBubble: React.FC<{ result: PurityResult; mine: boolean; time?: string; onTakeTest?: () => void }> = ({ result, mine, time, onTakeTest }) => (
  <div data-testid="purity-score-card" className="min-w-64 max-w-sm rounded-2xl border border-berry/50 bg-gradient-to-br from-[#2b1734] to-[#1a111f] p-4 text-fg">
    <p className="text-xs font-semibold uppercase tracking-wider text-berry">Sapphic Purity Score</p>
    <p className="mt-2 text-4xl font-bold text-berry">{result.percentage}%</p>
    <p className="mt-1 font-semibold text-fg">{result.rank}</p>
    <p className="mt-1 text-xs leading-snug text-muted">{result.description}</p>
    {!mine && <button type="button" onClick={(e) => { e.stopPropagation(); onTakeTest?.(); }} className="mt-4 rounded-full bg-berry px-4 py-2 text-xs font-semibold text-ink">Take the Test</button>}
    {time && <span className="float-right mt-4 text-xs text-subtle">{time}</span>}
  </div>
);
