export type PurityResult = { score: number; percentage: number; rank: string; description: string };

export const PURITY_RESULT_KEY = 'queerspace_sapphic_purity_result';
export const purityRank = (score: number) => score >= 90 ? ['Pure Stardust ✨', 'Innocent baby gay energy—still waiting for your first plot twist'] : score >= 70 ? ['Soft Stargazer 🌸', 'Hopeless romantic with a secret playlist and a few bold moments'] : score >= 45 ? ['Cosmic Flirt 💜', "You've survived situationships, late-night drives, and at least one U-Haul"] : score >= 20 ? ['Midnight Siren 🔥', 'No stranger to late-night adventures, hickeys, or making the first move'] : ['Supernova 🌌', 'Fearless, experienced, and practically a queer legend'];
export const savePurityResult = (result: PurityResult) => { try { localStorage.setItem(PURITY_RESULT_KEY, JSON.stringify(result)); } catch { /* private convenience only */ } };
export const loadPurityResult = (): PurityResult | null => { try { const r = JSON.parse(localStorage.getItem(PURITY_RESULT_KEY) || 'null'); return r && Number.isInteger(r.score) && typeof r.percentage === 'number' && typeof r.rank === 'string' ? r : null; } catch { return null; } };
