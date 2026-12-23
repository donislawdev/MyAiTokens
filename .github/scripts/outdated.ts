// Versions that are written down by hand, where Dependabot does not look. Runs once a week, in .github/workflows/weekly.yml.
//   node .github/scripts/outdated.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';
import runtime from '../../packaging/runtime.json' with { type: 'json' };
import { errorMessage } from '../../src/values.ts';

export interface NodeRelease { version: string; date: string; security: boolean }
export interface Tool { name: string; repository: string; file: string; pattern: RegExp }
// WiX is missing here on purpose: packaging/windows.ts says why it stays at its version.
export const tools: Tool[] = [
  { name: 'actionlint', repository: 'rhysd/actionlint', file: '.github/workflows/lint.yml', pattern: /actionlint@v([\d.]+)/ },
  { name: 'Semgrep', repository: 'semgrep/semgrep', file: '.github/workflows/security.yml', pattern: /semgrep:([\d.]+)@sha256/ }
];
const numbers = (version: string) => version.replace(/^v/, '').split('.').map(Number);
export function isNewer(one: string, other: string): boolean {
  const a = numbers(one), b = numbers(other), at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}

// People run the Node.js of the packages with their keys in it, so a missing security update is the reason for a new release.
export function missedUpdates(used: string, releases: NodeRelease[]): { security: string[]; other: string[] } {
  const same = releases.filter(({ version }) => numbers(version)[0] === numbers(used)[0]);
  if (!same.some(({ version }) => version === `v${used}`)) throw new Error(`nodejs.org does not list version ${used}.`);
  const newer = same.filter(({ version }) => isNewer(version, used));
  const names = (security: boolean) => newer.filter(release => release.security === security).map(({ version, date }) => `${version} of ${date}`);
  return { security: names(true), other: names(false) };
}
export function pinned({ name, pattern }: Tool, text: string): string {
  const found = pattern.exec(text)?.[1];
  if (!found) throw new Error(`The version of ${name} is not where it should be.`);
  return found;
}

async function read<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const answer = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}.`);
  return await answer.json() as T;
}
async function checkNode(): Promise<string[]> {
  const { security, other } = missedUpdates(runtime.version, await read<NodeRelease[]>('https://nodejs.org/dist/index.json'));
  if (other.length) console.log(`Node.js ${runtime.version} in the packages: newer without security fixes are ${other.join(', ')}.`);
  return security.length ? [`Node.js ${runtime.version} in the Windows packages misses security fixes: ${security.join(', ')}. Change packaging/runtime.json and make a release.`] : [];
}
async function checkTool(tool: Tool): Promise<string[]> {
  const used = pinned(tool, readFileSync(path.join(import.meta.dirname, '..', '..', tool.file), 'utf8'));
  const token = process.env.GH_TOKEN, { tag_name: newest, published_at: date } = await read<{ tag_name: string; published_at: string }>(`https://api.github.com/repos/${tool.repository}/releases/latest`, token ? { authorization: `Bearer ${token}` } : {});
  // A stolen or broken release is usually found within days, so nobody has to hurry.
  const isSettled = Date.now() - Date.parse(date) > 7 * 86400000;
  return isNewer(newest, used) && isSettled ? [`${tool.name} ${used} in ${tool.file} is old. The newest is ${newest} of ${date.slice(0, 10)}.`] : [];
}

if (import.meta.main) {
  const answers = await Promise.allSettled([checkNode(), ...tools.map(checkTool)]);
  const problems = answers.flatMap(answer => answer.status === 'fulfilled' ? answer.value : [errorMessage(answer.reason)]);
  for (const problem of problems) console.log(problem);
  if (!problems.length) console.log('Everything that is pinned by hand is up to date.');
  process.exitCode = problems.length ? 1 : 0;
}
