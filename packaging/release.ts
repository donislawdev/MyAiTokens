// What a release has to fulfil, and the small steps that GitHub does for it. A release has four parts:
//   1. A tag starts .github/workflows/release.yml. It checks the commit, builds every package on a computer of its kind, tries it, and
//      opens an empty draft.
//   2. packaging/sign.ts, on the computer with the card that has the key: signs, there and on a Mac, and puts the packages into the draft.
//   3. .github/workflows/attest-release.yml: GitHub states what is in these packages.
//   4. A person publishes the draft, and .github/workflows/verify-release.yml downloads everything like a user and checks it.
// Every step is a command here: node packaging/release.ts <step> [folder] [value]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { findProgram } from '../src/project/programs.ts';
import { errorMessage } from '../src/values.ts';
import { kinds, nameOf } from './files.ts';

const root = path.join(import.meta.dirname, '..');
export const repository = manifest.homepage.replace('https://github.com/', '');
export const tag = `v${manifest.version}`;
const statementType = 'https://spdx.dev/Document/v2.3';
// The names that start with "verify" are only for checking a download, and GitHub lists the files of a release by their names.
export const files = {
  contents: `verify-MyAiTokens-${tag}.spdx.json`,
  sums: 'verify-SHA256SUMS.txt',
  statement: `verify-MyAiTokens-${tag}.sigstore.json`
};
export const packages = kinds.map(kind => nameOf(kind));
// The computers of GitHub that build them, by the names in .github/workflows/release.yml.
export const machines = ['ubuntu-latest', 'ubuntu-24.04-arm', 'windows-latest', 'windows-11-arm', 'macos-latest'];

export const gh = (...args: string[]) =>
  execFileSync(findProgram('gh'), args, {
    encoding: 'utf8',
    env: { ...process.env, GH_REPO: repository },
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 5e7
  });
export const digestOf = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
export const refuse = (problems: string[]) => {
  if (problems.length) throw new Error(problems.join('\n'));
};

// --- The changelog ---
// What the page of the release says about the changes, word for word as in CHANGELOG.md.
export function changesOf(changelog: string, version: string): string {
  const parts = changelog.replaceAll('\r\n', '\n').split(/^## /m).slice(1);
  const named = (name: string) => parts.find(part => part.startsWith(`[${name}]`));
  const textOf = (part = '') =>
    part
      .slice(part.indexOf('\n') + 1)
      .replace(/^\[[^\]\n]+\]: \S+$/gm, '')
      .trim();
  const mine = named(version);
  if (!mine || !/^\[[^\]]+\] - \d{4}-\d\d-\d\d\n/.test(mine)) throw new Error(`CHANGELOG.md has no part "## [${version}] - <date>".`);
  if (!textOf(mine)) throw new Error(`CHANGELOG.md says nothing about ${version}.`);
  if (textOf(named('Unreleased'))) {
    throw new Error('CHANGELOG.md still has changes under "Unreleased". They would go out without being mentioned.');
  }
  return textOf(mine);
}
const notes = () => `${changesOf(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), manifest.version)}

## Download

| Your computer | File |
|---|---|
| Windows 10 or later, Intel or AMD | \`${nameOf('windows-x64.msi')}\` installs the app. \`${nameOf('windows-x64.zip')}\` is the same without an installer |
| Windows 11, ARM | \`${nameOf('windows-arm64.msi')}\` or \`${nameOf('windows-arm64.zip')}\` |
| macOS 13.5 or later, Apple silicon | \`${nameOf('macos-arm64.tar.gz')}\` |
| Linux, Intel or AMD | \`${nameOf('linux-x64.tar.gz')}\` |
| Linux, ARM with 64 bits | \`${nameOf('linux-arm64.tar.gz')}\` |

Nothing else has to be installed. [The README](${manifest.homepage}#install-it) says how to start each of them. The files for Windows and macOS are signed.

The files that start with \`verify\` are for [checking a download](${manifest.homepage}#checking-a-download).
`;

// --- The commit ---
interface Run {
  workflowName: string;
  status: string;
  conclusion: string;
  headBranch: string;
  event: string;
}
// These run for every commit on main. A tag builds only what they have passed. GitHub itself starts CodeQL, which is switched on in the
// settings of the repository and has no file here.
export const requiredWorkflows = ['ci', 'lint', 'security'];
export const startedByGitHub = 'CodeQL';
export function readRuns(runs: Run[]): { waiting: string[]; failed: string[] } {
  const last = [...requiredWorkflows, startedByGitHub].map(name => ({
    name,
    run: runs.find(
      run => run.workflowName === name && run.headBranch === 'main' && run.event === (name === startedByGitHub ? 'dynamic' : 'push')
    )
  }));
  return {
    waiting: last.filter(({ run }) => run && run.status !== 'completed').map(({ name }) => name),
    failed: last
      .filter(({ run }) => !run || (run.status === 'completed' && run.conclusion !== 'success'))
      .map(({ name, run }) => `${name}: ${run ? run.conclusion : 'it has not run for this commit on main'}`)
  };
}
async function checkRuns() {
  for (const end = Date.now() + 30 * 60000; ; await new Promise(resolve => setTimeout(resolve, 30000))) {
    const { waiting, failed } = readRuns(
      JSON.parse(gh('run', 'list', '--commit', process.env.GITHUB_SHA ?? '', '--json', 'workflowName,status,conclusion,headBranch,event'))
    );
    refuse(failed);
    if (!waiting.length) return;
    if (Date.now() > end) throw new Error(`Still running after half an hour: ${waiting.join(', ')}.`);
    console.log(`Waiting for ${waiting.join(', ')}.`);
  }
}

// --- The page of the release ---
interface Asset {
  name: string;
  digest?: string | null;
}
interface ReleasePage {
  isDraft: boolean;
  assets: Asset[];
}
export function readPage(): ReleasePage | null {
  // "Not found" and "no connection" look the same to a program that asks for one release, so this asks for the list.
  const known = JSON.parse(gh('release', 'list', '--limit', '200', '--json', 'tagName')) as { tagName: string }[];
  return known.some(({ tagName }) => tagName === tag) ? JSON.parse(gh('release', 'view', tag, '--json', 'isDraft,assets')) : null;
}
// What is wrong with the files of a release, compared with the ones that were signed. GitHub calculates the checksum of what it has received.
export function pageProblems({ assets }: ReleasePage, signed: Record<string, string>, more: string[] = []): string[] {
  const names = [...Object.keys(signed), ...more];
  const found = new Map(assets.map(({ name, digest }) => [name, digest]));
  return [
    ...names.filter(name => !found.has(name)).map(name => `${name} is missing.`),
    ...assets.filter(({ name }) => !names.includes(name)).map(({ name }) => `${name} does not belong there.`),
    ...Object.entries(signed)
      .filter(([name, digest]) => found.has(name) && found.get(name) !== `sha256:${digest}`)
      .map(([name]) => `${name} is not the file that was signed.`)
  ];
}

// --- Checksums ---
export const writeSums = (digests: Record<string, string>) =>
  Object.entries(digests)
    .map(([name, digest]) => `${digest}  ${name}\n`)
    .join('');
export function readSums(text: string): Record<string, string> {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const found = lines.map(line => /^([0-9a-f]{64}) [ *]([\w.-]+)$/.exec(line));
  if (!lines.length || found.includes(null)) throw new Error('This is not a list of checksums.');
  if (new Set(found.map(line => line![2])).size !== lines.length) throw new Error('The list of checksums has one file twice.');
  return Object.fromEntries(found.map(line => [line![2], line![1]]));
}
// Every file of the list is there with its checksum, and nothing else is there.
export function folderProblems(folder: string, more: string[] = []): string[] {
  const sums = readSums(readFileSync(path.join(folder, files.sums), 'utf8'));
  const expected = [...packages, files.contents];
  const assets = readdirSync(folder)
    .filter(name => name !== files.sums)
    .map(name => ({ name, digest: `sha256:${digestOf(path.join(folder, name))}` }));
  return [
    ...expected.filter(name => !(name in sums)).map(name => `The list of checksums does not name ${name}.`),
    ...pageProblems({ isDraft: false, assets }, sums, more)
  ];
}

// --- What GitHub states about the packages ---
// `gh` checks the signature of the statement. The rest says who may have made it: this workflow, for this tag, on a computer of GitHub.
export const attested = (file: string, more: string[] = []) => [
  'attestation',
  'verify',
  file,
  '--repo',
  repository,
  '--predicate-type',
  statementType,
  ...more
];
const byWorkflow = [
  '--signer-workflow',
  `${repository}/.github/workflows/attest-release.yml`,
  '--source-ref',
  `refs/tags/${tag}`,
  '--deny-self-hosted-runners'
];
// The commands that the README gives to people, for this version.
export const readmeCommands = (readme: string, version: string) =>
  [...readme.matchAll(/^(gh attestation verify .*?)\r?$/gm)].map(([, command]) => command.replaceAll('X.Y.Z', version).split(' ').slice(1));
function checkStatements(folder: string, bundle: string) {
  for (const name of packages) {
    for (const from of [[], ['--bundle', bundle]]) gh(...attested(path.join(folder, name), [...byWorkflow, ...from]));
  }
}

const steps: Record<string, (folder: string, value: string) => unknown> = {
  // Part 1. The tag, the page, the changelog, and the checks of the commit.
  async check(name) {
    if (name !== tag) throw new Error(`The tag is ${name}, and package.json has version ${manifest.version}.`);
    // GitHub makes its statements only for public repositories, and they would be missing at the very end.
    if (JSON.parse(gh('repo', 'view', repository, '--json', 'visibility')).visibility !== 'PUBLIC') {
      throw new Error('A release needs a public repository.');
    }
    if (readPage()?.isDraft === false) throw new Error(`${tag} is published already. A new version needs a new number.`);
    notes();
    await checkRuns();
  },
  draft() {
    const page = readPage();
    if (page && !page.isDraft) throw new Error(`${tag} is published already.`);
    if (page) return console.log(`The draft of ${tag} is there already, and stays as it is.`);
    const file = path.join(process.env.RUNNER_TEMP ?? path.join(root, 'dist'), 'notes.md');
    writeFileSync(file, notes());
    gh('release', 'create', tag, '--draft', '--verify-tag', '--title', `My AI Tokens ${manifest.version}`, '--notes-file', file);
  },
  // Part 3. The digest comes from the computer that signed, so what is stated here is about those files.
  fetch(folder, digest) {
    if (process.env.GITHUB_REF !== `refs/tags/${tag}`) {
      throw new Error(`This has to run from the tag ${tag}, not from ${process.env.GITHUB_REF}.`);
    }
    if (!readPage()?.isDraft) throw new Error(`There is no draft of ${tag}.`);
    mkdirSync(folder, { recursive: true });
    gh('release', 'download', tag, '--dir', folder);
    if (digestOf(path.join(folder, files.sums)) !== digest) {
      throw new Error('The checksums in the draft are not the ones that were written when it was signed.');
    }
    refuse(folderProblems(folder));
  },
  attach(folder, bundle) {
    const statement = path.join(path.dirname(folder), files.statement);
    writeFileSync(statement, readFileSync(bundle));
    for (const name of packages) gh(...attested(path.join(folder, name), [...byWorkflow, '--bundle', statement]));
    gh('release', 'upload', tag, statement);
  },
  // Part 4. Like somebody who downloads it.
  page(folder) {
    const page = readPage();
    if (!page || page.isDraft) throw new Error(`${tag} is not published.`);
    mkdirSync(folder, { recursive: true });
    gh('release', 'download', tag, '--dir', folder);
    refuse([
      ...folderProblems(folder, [files.statement]),
      ...pageProblems(page, readSums(readFileSync(path.join(folder, files.sums), 'utf8')), [files.sums, files.statement])
    ]);
    checkStatements(folder, path.join(folder, files.statement));
    const commands = readmeCommands(readFileSync(path.join(root, 'README.md'), 'utf8'), manifest.version);
    if (!commands.length) throw new Error('The README has no command that checks a download.');
    for (const command of commands) execFileSync(findProgram('gh'), command, { cwd: folder, stdio: 'inherit' });
  }
};

if (import.meta.main) {
  const [step = '', folder = '', value = ''] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(steps, step)) throw new Error(`The steps are ${Object.keys(steps).join(', ')}.`);
    await steps[step](folder, value);
    console.log(`${step}: done for ${tag}.`);
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
