// Builds the message that asks the model to review changes. The review is done on the diff (git_diff), not on whole files, which keeps
// the token use low.
import { t } from '../texts/index.ts';

const refPattern = /^\w[\w./@~^{}-]{0,199}$/;

type ReviewTarget = { kind: 'changes' } | { kind: 'pr'; number: number; url: string } | { kind: 'branch'; name: string };

// "https://github.com/owner/repo/pull/123/files" -> { kind: 'pr', number: 123, url }. A branch or tag name -> { kind: 'branch', name }.
// Empty input means the uncommitted changes. Anything else is refused with a message for the user.
export function parseReviewTarget(input: unknown): ReviewTarget {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return { kind: 'changes' };
  const pull = /^https?:\/\/[^\s/]+\/([^\s/]+)\/([^\s/]+)\/pull\/(\d{1,9})(?:[/?#]\S*)?$/i.exec(text);
  if (pull) {
    return {
      kind: 'pr',
      number: Number(pull[3]),
      url: `https://${text
        .replace(/^https?:\/\//i, '')
        .split('/')
        .slice(0, 5)
        .join('/')}`
    };
  }
  if (/^https?:\/\//i.test(text)) throw new Error(t('review.badLink'));
  if (!refPattern.test(text) || text.includes('..')) throw new Error(t('review.badName'));
  return { kind: 'branch', name: text };
}

const fallback = 'If git_diff is not available in this conversation, use run_command with git diff instead.';

export function reviewPrompt(input: unknown): string {
  const target = parseReviewTarget(input);
  let subject;
  let how;
  if (target.kind === 'changes') {
    subject = 'my uncommitted changes in this project';
    how = 'Call git_diff with view "stat" to see what changed. (Use staged=true if I only want the staged part.)';
  } else if (target.kind === 'branch') {
    subject = `the branch ${target.name}`;
    how = `Call git_diff with view "stat", base "origin/main" (use "origin/master" if that does not exist) and head "${target.name}", then view "log" for the commit messages.`;
  } else {
    subject = `the pull request ${target.url}`;
    how = `Run \`git fetch origin pull/${target.number}/head:pr-${target.number}\` with run_command (I will approve it once; if the remote is not called origin, ask me). Then call git_diff with view "stat", base "origin/main" (or "origin/master", or the branch the pull request targets) and head "pr-${target.number}", and view "log" for the commit messages.`;
  }
  return [
    `Review ${subject}.`,
    '',
    'How to do it, keeping token use low:',
    `1. ${how} ${fallback}`,
    '2. Read the diff in pages. Open a whole file only when the diff is not enough to judge a change (for example to check a caller or a type). Do not read files that are unrelated to the changes.',
    '3. This is a review only: do not edit files and do not commit.',
    '',
    'Report:',
    '- A short summary and a verdict: approve, approve with comments, or request changes.',
    '- Findings, most serious first. For each one: severity (blocker, major, minor, nit), `path:line`, what is wrong and why it matters, and a concrete fix.',
    '- Risks: security, data loss, concurrency, error handling, API or backwards compatibility. Missing or weak tests.',
    '- Do not restate the diff and do not pad with praise. If there is nothing to report in an area, say so in a few words.'
  ].join('\n');
}
