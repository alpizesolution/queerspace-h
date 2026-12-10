import { auth } from '../lib/firebase.ts';

export type PurityResult = { score: number; percentage: number; rank: string; description: string };

export const PURITY_RESULT_KEY = 'queerspace_sapphic_purity_result';
export const purityRank = (score: number) => score >= 90 ? ['Pure Stardust ✨', 'Innocent baby gay energy—still waiting for your first plot twist'] : score >= 70 ? ['Soft Stargazer 🌸', 'Hopeless romantic with a secret playlist and a few bold moments'] : score >= 45 ? ['Cosmic Flirt 💜', "You've survived situationships, late-night drives, and at least one U-Haul"] : score >= 20 ? ['Midnight Siren 🔥', 'No stranger to late-night adventures, hickeys, or making the first move'] : ['Supernova 🌌', 'Fearless, experienced, and practically a queer legend'];
// The score is kept on this device and belongs to whoever made it: it is saved with that account's id, and another account never gets it.
// One made with no session (the public page, before choosing how to continue) has no owner; signing in to an account clears it.
const currentOwner = (): string | null => auth?.currentUser?.uid ?? null;

export const savePurityResult = (result: PurityResult) => { try { localStorage.setItem(PURITY_RESULT_KEY, JSON.stringify({ ...result, owner: currentOwner() })); } catch { /* private convenience only */ } };

export const loadPurityResult = (): PurityResult | null => {
  try {
    const r = JSON.parse(localStorage.getItem(PURITY_RESULT_KEY) || 'null');
    if (!r || !Number.isInteger(r.score) || typeof r.percentage !== 'number' || typeof r.rank !== 'string') return null;
    const me = currentOwner();
    if (r.owner && r.owner !== me) {
      if (me) localStorage.removeItem(PURITY_RESULT_KEY); // someone else is signed in now (not merely a session still being restored)
      return null;
    }
    return { score: r.score, percentage: r.percentage, rank: r.rank, description: r.description };
  } catch { return null; }
};
