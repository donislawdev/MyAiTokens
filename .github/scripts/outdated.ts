// What is written down by hand and becomes old where Dependabot does not look. Runs once a week, in .github/workflows/weekly.yml.
//   node .github/scripts/outdated.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';
import runtime from '../../packaging/runtime.json' with { type: 'json' };
import { onlineProviders } from '../../src/providers/registry.ts';
import { errorMessage } from '../../src/values.ts';

interface NodeRelease {
  version: string;
  date: string;
  security: boolean;
}
interface Release {
  tag_name: string;
  published_at: string;
  prerelease: boolean;
}
// packaging/windows.ts says why WiX stays within version 5. A correction of that version would still be welcome.
export const wix = {
  repository: 'wixtoolset/wix',
  major: 5,
  files: ['packaging/windows.ts', '.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/workflows/verify-release.yml'],
  pattern: /(?:wixVersion = '|wix --version )(\d+\.\d+\.\d+)/
};
const numbers = (version: string) => version.replace(/^v/, '').split('.').map(Number);
export function isNewer(one: string, other: string): boolean {
  const a = numbers(one);
  const b = numbers(other);
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}

// People run the Node.js of the packages with their keys in it, so a missing security update is the reason for a new release.
export function missedUpdates(used: string, releases: NodeRelease[]): { security: string[]; other: string[] } {
  const same = releases.filter(({ version }) => numbers(version)[0] === numbers(used)[0]);
  if (!same.some(({ version }) => version === `v${used}`)) throw new Error(`nodejs.org does not list version ${used}.`);
  const newer = same.filter(({ version }) => isNewer(version, used));
  const names = (security: boolean) =>
    newer.filter(release => release.security === security).map(({ version, date }) => `${version} of ${date}`);
  return { security: names(true), other: names(false) };
}
// The version that all of these texts agree on.
export function pinned(pattern: RegExp, texts: string[]): string {
  const found = new Set(texts.map(text => pattern.exec(text)?.[1]));
  const [version] = found;
  if (found.size !== 1 || !version) {
    throw new Error(`These places should say the same version: ${[...found].map(item => item ?? 'none').join(', ')}.`);
  }
  return version;
}
// A stolen or broken release is usually found within days, so nobody has to hurry.
const week = 7 * 86400000;
export function newestWithin(major: number, releases: Release[], now = Date.now()): string {
  const settled = releases
    .filter(
      ({ tag_name: tag, prerelease, published_at: date }) => !prerelease && numbers(tag)[0] === major && now - Date.parse(date) > week
    )
    .map(release => release.tag_name);
  if (!settled.length) throw new Error(`No release of version ${major} was found.`);
  return settled.reduce((best, tag) => (isNewer(tag, best) ? tag : best), settled[0]);
}
// The app counts with the prices that it has inside, and a limit is worth nothing with an old one.
export function oldPrices(
  now = Date.now(),
  list: { company: string; checked: string; pricingPage: string }[] = [...onlineProviders],
  days = 60
): string[] {
  // A date that cannot be read is not a recent one.
  const recent = (checked: string) => now - Date.parse(checked) <= days * 86400000;
  return list
    .filter(({ checked }) => !recent(checked))
    .map(
      ({ company, checked, pricingPage }) =>
        `The models and prices of ${company} were compared with the official page on ${checked}, more than ${days} days ago: ${pricingPage}`
    );
}

async function read<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const answer = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}.`);
  return (await answer.json()) as T;
}
async function checkNode(): Promise<string[]> {
  const { security, other } = missedUpdates(runtime.version, await read<NodeRelease[]>('https://nodejs.org/dist/index.json'));
  if (other.length) console.log(`Node.js ${runtime.version} in the packages: newer without security fixes are ${other.join(', ')}.`);
  return security.length
    ? [
        `Node.js ${runtime.version} in the packages misses security fixes: ${security.join(', ')}. Change packaging/runtime.json and make a release.`
      ]
    : [];
}
async function checkWix(): Promise<string[]> {
  const used = pinned(
    wix.pattern,
    wix.files.map(file => readFileSync(path.join(import.meta.dirname, '..', '..', file), 'utf8'))
  );
  const token = process.env.GH_TOKEN;
  const newest = newestWithin(
    wix.major,
    await read<Release[]>(
      `https://api.github.com/repos/${wix.repository}/releases?per_page=100`,
      token ? { authorization: `Bearer ${token}` } : {}
    )
  );
  return isNewer(newest, used) ? [`WiX ${used} is old, ${newest} is there. It is written in ${wix.files.join(', ')}.`] : [];
}

if (import.meta.main) {
  const answers = await Promise.allSettled([checkNode(), checkWix()]);
  const problems = [
    ...answers.flatMap(answer => (answer.status === 'fulfilled' ? answer.value : [errorMessage(answer.reason)])),
    ...oldPrices()
  ];
  for (const problem of problems) console.log(problem);
  if (!problems.length) console.log('Everything that is written down by hand is up to date.');
  process.exitCode = problems.length ? 1 : 0;
}
