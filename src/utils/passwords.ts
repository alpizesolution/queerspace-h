/**
 * Password rules for a member account: at least 8 characters, not one of the most common passwords, and not the username.
 * There are no "must contain a symbol" rules; length and not being guessable are what help. Firebase enforces its own minimum on the
 * server (the password policy in the Console), so this check is for a clear message, not the only protection. Nothing here is sent anywhere.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

// The passwords that account for a large share of break-ins, kept to those that are at least 8 characters (shorter ones fail the length rule).
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pa$$word', 'qwertyui', 'qwerty123', 'qwerty1234',
  'qwertyuiop', 'asdfghjk', 'asdfghjkl', 'zxcvbnm1', 'zxcvbnm123', '12345678', '123456789', '1234567890', '12345678910', '11111111', '00000000', '88888888',
  '87654321', '987654321', '123123123', '123456123456', 'iloveyou', 'iloveyou1', 'iloveyou2', 'iloveyou123', 'iloveyou12', 'princess', 'princess1', 'princess123',
  'sunshine', 'sunshine1', 'football', 'baseball', 'basketball', 'superman', 'batman123', 'trustno1', 'letmein1', 'letmein123', 'welcome1', 'welcome123', 'welcome12',
  'monkey123', 'dragon123', 'master123', 'shadow123', 'michael1', 'jennifer', 'jessica1', 'ashley123', 'charlie1', 'abc12345', 'abcd1234', 'abcdefgh', 'abc123456',
  'admin123', 'admin1234', 'administrator', 'changeme', 'changeme1', 'default1', 'login123', 'test1234', 'testing123', 'secret123', 'mypassword', 'mypassword1',
  'newpassword', 'whatever', 'starwars', 'pokemon1', 'minecraft', 'internet', 'computer', 'freedom1', 'lovelove', 'loveyou1', 'loveyou123', 'butterfly', 'rainbow1',
  'rainbow123', 'queerspace', 'queerspace1', 'queerspace123', 'sapphic1', 'sapphic123', 'lesbian1', 'lesbian123', 'philippines', 'manila123', 'pilipinas', 'kapamilya',
  'qazwsxedc', '1q2w3e4r', '1q2w3e4r5t', '1qaz2wsx', 'q1w2e3r4', 'zaq12wsx', 'aa123456', 'a1234567', 'a12345678', 'abcd12345', 'pass1234', 'pass12345', 'passpass',
]);

export type PasswordProblem = 'too-short' | 'too-long' | 'common' | 'contains-username' | 'mismatch';

/** The first problem with a new password, or null when it is acceptable. `confirm` is checked only when given. */
export function passwordProblem(password: string, username = '', confirm?: string): PasswordProblem | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return 'too-short';
  if (password.length > PASSWORD_MAX) return 'too-long';
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return 'common';
  const name = username.trim().toLowerCase();
  if (name.length >= 3 && lower.includes(name)) return 'contains-username';
  if (confirm !== undefined && confirm !== password) return 'mismatch';
  return null;
}

export function passwordProblemText(problem: PasswordProblem): string {
  switch (problem) {
    case 'too-short': return `Use at least ${PASSWORD_MIN} characters.`;
    case 'too-long': return 'That password is too long.';
    case 'common': return 'That password is too easy to guess. Try a few unrelated words.';
    case 'contains-username': return 'Your password can’t contain your username.';
    default: return 'The two passwords don’t match.';
  }
}
