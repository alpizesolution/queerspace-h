/**
 * What a visitor sees first. The decision is made from one fact: is there a saved session on this device?
 *
 *   saved session (a guest or a member)  -> 'app'      straight in; the existing birthday and profile steps run as they always did
 *   no session                            -> 'welcome'  Get Started / Sign In / Continue as Guest; nothing is created until one is chosen
 *   Firebase not set up (local mode)      -> 'app'      there is no account to choose
 *
 * The administrators' page (/admin) never reaches this: main.tsx mounts it instead of the member app, with its own Google sign-in.
 */
export type EntryStage = 'app' | 'welcome';

export function entryStageFor(state: { configured: boolean; hasSession: boolean }): EntryStage {
  return !state.configured || state.hasSession ? 'app' : 'welcome';
}

/** Left on this device by Get Started so the account choice appears once, after the profile. Never set for existing members. */
export const ONBOARDING_KEY = 'queerspace_onboarding';
export const ACCOUNT_CHOICE_PENDING = 'choice';
