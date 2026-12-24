// Signs the packages. The key for Windows is on a card that cannot be copied, and the one for macOS is in the keychain of a Mac, so this runs
// on the Windows computer that has the card and reaches the Mac over SSH, with a person who enters the PIN and the password. No computer of
// GitHub can do it, and one of our own that takes work from a public repository would take it from anybody.
//   npm run sign -- ready --mac you@the-mac      says whether both computers have everything that signing needs
//   npm run sign -- local                        signs the packages of this folder. They stay in dist/, and nothing is uploaded
//   npm run sign -- release --mac you@the-mac    signs what GitHub has built for the tag that is checked out, and puts it into the draft
//   npm run sign -- page                         only says whether the draft is complete, for example after a lost connection
// Without --mac, "ready" and "local" leave out macOS. Packages for Linux are not signed. Their checksums and the statement of GitHub count.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { findProgram } from '../src/project/programs.ts';
import { errorMessage } from '../src/values.ts';
import pin from './codesign.json' with { type: 'json' };
import { describeContents } from './contents.ts';
import { dist, packageFile, run, tar, type Kind, type Processor } from './files.ts';
import { bundle, program as macProgram } from './macos.ts';
import { digestOf, files, gh, machines, packages, pageProblems, readPage, refuse, repository, tag, writeSums } from './release.ts';
import { daysLeft, findCertificate, findSigntool, packageProblems, sign } from './signature.ts';
import { extract, files as folder, findWix, makeFiles, makeInstaller, makeZip, program } from './windows.ts';

const git = (...args: string[]) => execFileSync(findProgram('git'), args, { cwd: path.join(dist, '..'), encoding: 'utf8' }).trim();
const placeOf = (name: string) => path.join(dist, name);

// --- What was typed ---
export const stepNames = ['ready', 'local', 'release', 'page'] as const;
export function readArguments(typed: string[]): { step: (typeof stepNames)[number]; mac?: string } {
  const [name, ...rest] = typed;
  const step = stepNames.find(known => known === name);
  if (!step) throw new Error(`Say one of these: ${stepNames.join(', ')}.`);
  if (!rest.length && step !== 'release') return { step };
  const [option, mac = ''] = rest;
  // It goes to ssh, which would take a name that starts with a hyphen for one of its options.
  if (rest.length !== 2 || option !== '--mac' || !/^\w[\w.-]*(@\w[\w.-]*)?$/.test(mac)) {
    throw new Error(`Say which Mac signs: npm run sign -- ${step} --mac you@the-mac`);
  }
  return { step, mac };
}

// --- macOS ---
const ssh = (mac: string, command: string) =>
  execFileSync(findProgram('ssh'), [mac, command], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] }).trim();
function macIsReady(mac: string) {
  const known = ssh(mac, "security find-certificate -a -c 'Developer ID Application' -Z; xcrun --find notarytool");
  refuse([
    ...(known.includes(pin.macos.certificate.toUpperCase())
      ? []
      : ['The certificate of packaging/codesign.json is not on the Mac. After a renewal, the value in that file has to change too.']),
    ...(known.includes('/notarytool') ? [] : ['The Mac has no notarytool. It is a part of Xcode.'])
  ]);
  console.log('The Mac has the certificate and the tools.');
}
function filesIn(place: string): Map<string, string> {
  const names = readdirSync(place, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => path.join(entry.parentPath, entry.name));
  return new Map(names.map(file => [path.relative(place, file).replaceAll(path.sep, '/'), digestOf(file)]));
}
// A signature changes the program and adds two files. Anything else in the app is still what GitHub has built.
export function changesBySigning(before: string, after: string): string[] {
  const old = filesIn(before);
  const now = filesIn(after);
  const expected = new Set(
    [macProgram, 'Contents/_CodeSignature/CodeResources', 'Contents/CodeResources'].map(name => `${bundle}/${name}`)
  );
  return [...new Set([...old.keys(), ...now.keys()])].filter(
    name => old.get(name) !== now.get(name) && !(expected.has(name) && now.has(name))
  );
}
async function signMac(mac: string, unsigned: string, output: string) {
  const there = ssh(mac, 'mktemp -d "$HOME/my-ai-tokens-signing.XXXXXX"');
  if (!/^\/[\w./-]+$/.test(there)) throw new Error('The Mac did not name a folder for the work.');
  const here = mkdtempSync(path.join(tmpdir(), 'my-ai-tokens-signed-'));
  const signed = path.join(here, 'signed.tar.gz');
  try {
    await run('scp', ['-q', path.join(import.meta.dirname, 'sign-macos.sh'), `${mac}:${there}/sign.sh`]);
    await run('scp', ['-q', unsigned, `${mac}:${there}/app.tar.gz`]);
    execFileSync(findProgram('ssh'), ['-t', mac, `bash ${there}/sign.sh ${there} ${pin.macos.certificate} ${pin.macos.profile}`], {
      stdio: 'inherit'
    });
    await run('scp', ['-q', `${mac}:${there}/signed.tar.gz`, signed]);
    const [before, after] = ['before', 'after'].map(name => path.join(here, name));
    for (const [archive, place] of [
      [unsigned, before],
      [signed, after]
    ]) {
      mkdirSync(place);
      await run(tar, ['-xzf', archive, '-C', place]);
    }
    refuse(changesBySigning(before, after).map(name => `${name} is not what was sent to the Mac.`));
    cpSync(signed, output);
  } finally {
    ssh(mac, `rm -rf ${there}`);
    rmSync(here, { recursive: true, force: true });
  }
}

// --- Windows ---
type SignFile = (name: string, file: string) => Promise<void>;
// Asked before anything else. What is missing after the card has signed one file would leave half a release.
async function windowsIsReady(): Promise<SignFile> {
  const signtool = findSigntool();
  const certificate = await findCertificate();
  const days = certificate ? daysLeft(certificate.ends) : 0;
  findWix();
  refuse([
    ...(signtool ? [] : ['signtool.exe is not here. It is a part of the Windows SDK, under "Windows SDK Signing Tools".']),
    ...(!certificate
      ? [
          'The certificate of packaging/codesign.json is not here. Is the card in the reader, and does its program see it? After a renewal, the value in that file has to change too.'
        ]
      : days < 0
        ? [`The certificate ended ${-days} days ago.`]
        : [])
  ]);
  console.log(
    `The certificate for Windows is here, for ${days} more days.${days < 90 ? ' A renewed one has another value for packaging/codesign.json.' : ''}`
  );
  return async (name, file) => {
    console.log(`Signing ${name}. The program of the card may ask for the PIN.`);
    await sign(signtool!, certificate!.thumbprint, 'My AI Tokens', file);
    refuse(await packageProblems({ [name]: file }));
  };
}
// The program first, because both packages hold it, and then the installer itself. A ZIP cannot be signed.
async function signWindows(processor: Processor, signFile: SignFile) {
  const installer = packageFile(`windows-${processor}.msi`);
  await signFile(program, path.join(folder, program));
  await Promise.all([makeZip(processor), makeInstaller(processor)]);
  await signFile(path.basename(installer), installer);
}
// One after the other, because both are made in the same folder.
const processors: Processor[] = ['x64', 'arm64'];

// --- The release ---
// The files of the tag, as GitHub has built and tried them. Without a look at the statement that comes with them, this would sign whatever
// somebody has put there.
function fetchBuild(): (kind: Kind) => string {
  refuse([
    ...(git('tag', '--points-at', 'HEAD').split('\n').includes(tag) ? [] : [`This folder is not at ${tag}: git checkout ${tag}`]),
    ...(git('status', '--porcelain') ? ['This folder has changes that are not in the tag.'] : [])
  ]);
  if (!readPage()?.isDraft) throw new Error(`There is no draft of ${tag}. The workflow "release" opens it after the tag is pushed.`);
  const [build] = JSON.parse(
    gh(
      'run',
      'list',
      '--workflow',
      'release.yml',
      '--branch',
      tag,
      '--commit',
      git('rev-parse', 'HEAD'),
      '--status',
      'success',
      '--limit',
      '1',
      '--json',
      'databaseId'
    )
  ) as { databaseId: number }[];
  if (!build) throw new Error(`The workflow "release" has not succeeded for ${tag}.`);
  const place = placeOf('unsigned');
  const wanted = packages.filter(name => !name.endsWith('.msi'));
  rmSync(place, { recursive: true, force: true });
  mkdirSync(place, { recursive: true });
  for (const machine of machines) {
    gh('run', 'download', String(build.databaseId), '--name', `unsigned-${tag}-${machine}`, '--dir', place);
  }
  const found = readdirSync(place);
  refuse(
    new Set(found).symmetricDifference(new Set(wanted)).size ? [`The build has ${found.join(', ')}, and not ${wanted.join(', ')}.`] : []
  );
  for (const name of wanted) {
    gh(
      'attestation',
      'verify',
      path.join(place, name),
      '--repo',
      repository,
      '--signer-workflow',
      `${repository}/.github/workflows/release.yml`,
      '--source-ref',
      `refs/tags/${tag}`,
      '--deny-self-hosted-runners'
    );
  }
  return kind => path.join(place, path.basename(packageFile(kind)));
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
  if (!existsSync(placeOf(files.sums))) {
    throw new Error('The signed files are not in dist/, so there is nothing to compare the draft with.');
  }
  for (const end = Date.now() + minutes * 60000; ; await new Promise(resolve => setTimeout(resolve, 10000))) {
    const page = readPage();
    const problems = page ? pageProblems(page, signedDigests(), [files.statement]) : [`There is no draft of ${tag}.`];
    if (page && !page.isDraft) throw new Error(`${tag} is published already.`);
    if (!problems.length) return console.log(`The draft of ${tag} is complete. Read it, then publish it: ${manifest.homepage}/releases`);
    if (Date.now() > end) {
      throw new Error(
        `Do not publish yet.\n${problems.join('\n')}\nThe workflow "attest-release" says why its statement is missing. To look again: npm run sign -- page`
      );
    }
  }
}

const steps: Record<(typeof stepNames)[number], (mac?: string) => Promise<void>> = {
  async ready(mac) {
    await windowsIsReady();
    if (mac) macIsReady(mac);
  },
  async local(mac) {
    const app = packageFile('macos-arm64.tar.gz');
    if (mac && !existsSync(app)) {
      throw new Error(
        `${app} is not there. A Mac makes it with "npm run package", and so does the workflow "release" when it is started by hand.`
      );
    }
    const signFile = await windowsIsReady();
    if (mac) {
      macIsReady(mac);
      await signMac(mac, app, app);
    }
    for (const processor of processors) {
      await makeFiles(processor);
      await signWindows(processor, signFile);
    }
    const made = processors.flatMap(processor => [packageFile(`windows-${processor}.zip`), packageFile(`windows-${processor}.msi`)]);
    console.log(`\n${[...(mac ? [app] : []), ...made].join('\n')}`);
  },
  async release(mac) {
    const signFile = await windowsIsReady();
    macIsReady(mac!);
    const built = fetchBuild();
    await signMac(mac!, built('macos-arm64.tar.gz'), packageFile('macos-arm64.tar.gz'));
    for (const processor of processors) {
      await extract(built(`windows-${processor}.zip`));
      await signWindows(processor, signFile);
      cpSync(built(`linux-${processor}.tar.gz`), packageFile(`linux-${processor}.tar.gz`));
    }
    upload();
    await waitForPage(10);
  },
  page: () => waitForPage(0)
};
if (import.meta.main) {
  try {
    const { step, mac } = readArguments(process.argv.slice(2));
    if (process.platform !== 'win32') throw new Error('Signing starts on the Windows computer that has the card.');
    await steps[step](mac);
  } catch (error) {
    console.error(`\n${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
