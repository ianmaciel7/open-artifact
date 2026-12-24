/**
 * Whether a text plainly holds a credential: a private key block, or a token whose prefix says what it is.
 *
 * It is a net for a slip, not a scanner: a password, or a token with no prefix of its own, passes. The answer names the
 * kind only, never the text it matched, so a refusal can be shown and logged.
 *
 * Platform neutral: no Node or DOM APIs.
 */

/** Not inside a longer word (a token starts where a word does). */
const START = '(?<![A-Za-z0-9_-])';

const KINDS: ReadonlyArray<readonly [kind: string, pattern: RegExp]> = [
  ['a private key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/],
  ['a GitHub token', new RegExp(`${START}(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`)],
  ['a GitLab token', new RegExp(`${START}glpat-[A-Za-z0-9_-]{16,}`)],
  // One unbroken run, or a known second prefix: `sk-` also starts ordinary hyphenated names.
  ['an API key (sk-…)', new RegExp(`${START}sk-(?:[A-Za-z0-9]{20,}|(?:ant|proj|svcacct|admin|or)-[A-Za-z0-9_-]{16,})`)],
  ['a Stripe key', new RegExp(`${START}(?:[sr]k_(?:live|test)_|whsec_)[A-Za-z0-9]{16,}`)],
  ['an AWS access key', new RegExp(`${START}(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`)],
  ['a Slack token', new RegExp(`${START}(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}`)],
  ['a Google API key', new RegExp(`${START}AIza[A-Za-z0-9_-]{35}`)],
  ['an npm token', new RegExp(`${START}npm_[A-Za-z0-9]{36}`)],
  // An Open Artifacts site's own access and refresh tokens.
  ['an Open Artifacts token', new RegExp(`${START}oa_[ar]t_[A-Za-z0-9_-]{20,}`)],
  ['a signed token (JWT)', new RegExp(`${START}eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`)],
];

/** The kind of credential the text plainly holds (the first one found), or `null`. */
export function plainCredential(text: string): string | null {
  return KINDS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
