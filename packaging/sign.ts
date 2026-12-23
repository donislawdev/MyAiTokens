// Signs the packages for Windows. The key is on a card that cannot be copied, so this runs on the computer that has the card, with a person who
// enters the PIN. No computer of GitHub can do it, and one of our own that takes work from a public repository would take it from anybody.
//   npm run sign -- ready       says whether this computer has everything that signing needs
//   npm run sign -- local       signs the packages of this folder. They stay in dist/, and nothing is uploaded
//   npm run sign -- release     signs what GitHub has built for the tag that is checked out, and puts it into the draft
//   npm run sign -- page        only says whether the draft is complete, for example after a lost connection
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { errorMessage } from '../src/values.ts';
import { extract, files as folder, findWix, makeFiles, makeInstaller, makeZip, packageName } from './build.ts';
import { describeContents } from './contents.ts';
import { digestOf, files, gh, packages, pageProblems, readPage, refuse, repository, tag, writeSums } from './release.ts';
import { daysLeft, findCertificate, findSigntool, packageProblems, sign } from './signature.ts';

const dist = path.dirname(folder), root = path.join(dist, '..'), program = path.join(folder, 'MyAiTokens.exe');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const placeOf = (name: string) => path.join(dist, name);

// Asked before anything else. What is missing after the card has signed one file would leave half a release.
async function ready(): Promise<(name: string, file: string) => Promise<void>> {
  const signtool = findSigntool(), certificate = await findCertificate(), days = certificate ? daysLeft(certificate.ends) : 0;
  findWix();
  refuse([
    ...(signtool ? [] : ['signtool.exe is not here. It is a part of the Windows SDK, under "Windows SDK Signing Tools".']),
    ...(!certificate ? ['The certificate of packaging/codesign.json is not here. Is the card in the reader, and does its program see it? After a renewal, the value in that file has to change too.'] : days < 0 ? [`The certificate ended ${-days} days ago.`] : [])
  ]);
  console.log(`The certificate is here, for ${days} more days.${days < 90 ? ' A renewed one has another value for packaging/codesign.json.' : ''}`);
  return async (name, file) => {
    console.log(`Signing ${name}. The program of the card may ask for the PIN.`);
    await sign(signtool!, certificate!.thumbprint, 'My AI Tokens', file);
    refuse(await packageProblems({ [name]: file }));
  };
}
// The program first, because both packages hold it, and then the installer itself. A ZIP cannot be signed.
async function signPackages(signFile: (name: string, file: string) => Promise<void>) {
  await signFile('MyAiTokens.exe', program);
  await Promise.all([makeZip(), makeInstaller()]);
  await signFile(files.msi, packageName('msi'));
}

// The files of the tag, as GitHub has built and tried them. Without a look at the statement that comes with them, this would sign whatever
// somebody has put there.
async function fetchBuild() {
  refuse([
    ...(git('tag', '--points-at', 'HEAD').split('\n').includes(tag) ? [] : [`This folder is not at ${tag}: git checkout ${tag}`]),
    ...(git('status', '--porcelain') ? ['This folder has changes that are not in the tag.'] : [])
  ]);
  if (!readPage()?.isDraft) throw new Error(`There is no draft of ${tag}. The workflow "release" opens it after the tag is pushed.`);
  const [build] = JSON.parse(gh('run', 'list', '--workflow', 'release.yml', '--branch', tag, '--commit', git('rev-parse', 'HEAD'), '--status', 'success', '--limit', '1', '--json', 'databaseId')) as { databaseId: number }[];
  if (!build) throw new Error(`The workflow "release" has not succeeded for ${tag}.`);
  const place = placeOf('unsigned'), zip = path.join(place, files.zip);
  rmSync(place, { recursive: true, force: true }); mkdirSync(place, { recursive: true });
  gh('run', 'download', String(build.databaseId), '--name', `unsigned-${tag}`, '--dir', place);
  refuse(readdirSync(place).join() === files.zip ? [] : [`The build has ${readdirSync(place).join(', ')}, and not only ${files.zip}.`]);
  gh('attestation', 'verify', zip, '--repo', repository, '--signer-workflow', `${repository}/.github/workflows/release.yml`, '--source-ref', `refs/tags/${tag}`, '--deny-self-hosted-runners');
  await extract(zip);
}
const signedDigests = () => Object.fromEntries([...packages, files.contents, files.sums].map(name => [name, digestOf(placeOf(name))]));
function upload() {
  const digests = Object.fromEntries(packages.map(name => [name, digestOf(placeOf(name))]));
  writeFileSync(placeOf(files.contents), `${JSON.stringify(describeContents(digests), null, 2)}\n`);
  writeFileSync(placeOf(files.sums), writeSums({ ...digests, [files.contents]: digestOf(placeOf(files.contents)) }));
  const page = readPage();
  if (!page?.isDraft) throw new Error(`${tag} is not a draft any more, so nothing was changed there.`);
  // An earlier try can have left a statement about other files.
  if (page.assets.some(({ name }) => name === files.statement)) gh('release', 'delete-asset', tag, files.statement, '--yes');
  gh('release', 'upload', tag, ...[...packages, files.contents, files.sums].map(placeOf), '--clobber');
  gh('workflow', 'run', 'attest-release.yml', '--ref', tag, '-f', `digest=${digestOf(placeOf(files.sums))}`);
}
async function waitForPage(minutes: number) {
  if (!existsSync(placeOf(files.sums))) throw new Error('The signed files are not in dist/, so there is nothing to compare the draft with.');
  for (const end = Date.now() + minutes * 60000; ; await new Promise(resolve => setTimeout(resolve, 10000))) {
    const page = readPage(), problems = page ? pageProblems(page, signedDigests(), [files.statement]) : [`There is no draft of ${tag}.`];
    if (page && !page.isDraft) throw new Error(`${tag} is published already.`);
    if (!problems.length) return console.log(`The draft of ${tag} is complete. Read it, then publish it: ${manifest.homepage}/releases`);
    if (Date.now() > end) throw new Error(`Do not publish yet.\n${problems.join('\n')}\nThe workflow "attest-release" says why its statement is missing. To look again: npm run sign -- page`);
  }
}

const steps: Record<string, () => Promise<unknown>> = {
  ready,
  async local() {
    const signFile = await ready();
    await makeFiles(); await signPackages(signFile);
    console.log(`\n${packageName('zip')}\n${packageName('msi')}`);
  },
  async release() {
    const signFile = await ready();
    await fetchBuild(); await signPackages(signFile);
    upload(); await waitForPage(10);
  },
  page: () => waitForPage(0)
};
if (import.meta.main) {
  const [step = '', ...more] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(steps, step) || more.length) throw new Error(`Say one of these: ${Object.keys(steps).join(', ')}.`);
    if (process.platform !== 'win32') throw new Error('The packages for Windows are signed on Windows.');
    await steps[step]();
  } catch (error) { console.error(`\n${errorMessage(error)}\n`); process.exitCode = 1; }
}
