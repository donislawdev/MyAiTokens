// What every package has inside: the app as it is in this repository, and an unchanged Node.js from nodejs.org, so nothing has to be installed
// first. The files for one system are made on that system.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { windowsFolder } from '../src/values.ts';
import runtime from './runtime.json' with { type: 'json' };

const root = path.join(import.meta.dirname, '..');
export const dist = path.join(root, 'dist');
export const version = manifest.version;
export type Build = keyof typeof runtime.sha256;
// Every package that people can download, and the Node.js that is in it.
export const nodeIn = {
  'windows-x64.msi': 'win-x64.zip',
  'windows-x64.zip': 'win-x64.zip',
  'windows-arm64.msi': 'win-arm64.zip',
  'windows-arm64.zip': 'win-arm64.zip',
  'macos-arm64.tar.gz': 'darwin-arm64.tar.gz',
  'linux-x64.tar.gz': 'linux-x64.tar.gz',
  'linux-arm64.tar.gz': 'linux-arm64.tar.gz'
} as const satisfies Record<string, Build>;
export type Kind = keyof typeof nodeIn;
export const kinds = Object.keys(nodeIn) as Kind[];
// Intel and AMD, or ARM. There are packages for both on Windows and Linux.
export type Processor = 'x64' | 'arm64';
export const nameOf = (kind: Kind, of = version) => `MyAiTokens-v${of}-${kind}`;
export const packageFile = (kind: Kind) => path.join(dist, nameOf(kind));
export const nodeAddress = (build: Build) => `https://nodejs.org/dist/v${runtime.version}/node-v${runtime.version}-${build}`;

// Windows has a tar of its own that also reads ZIP files. The one of Git, which can come first in PATH, does not.
export const tar = process.platform === 'win32' ? path.join(windowsFolder(), 'System32', 'tar.exe') : 'tar';
export const run = (program: string, args: string[], env = process.env) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', reject);
    child.once('exit', code =>
      code === 0 ? resolve() : reject(new Error(`${path.basename(program)} ended with ${code}. What it said is above.`))
    );
  });

// The checksums in runtime.json come from SHASUMS256.txt of that version, and nothing else is used.
async function downloadNode(build: Build): Promise<string> {
  const address = nodeAddress(build);
  const archive = path.join(dist, 'downloads', path.basename(address));
  const isRight = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex') === runtime.sha256[build];
  const saved = await readFile(archive).catch(() => null);
  if (!saved || !isRight(saved)) {
    const answer = await fetch(address);
    if (!answer.ok) throw new Error(`nodejs.org answered ${answer.status} for ${address}`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (!isRight(bytes))
      throw new Error(`${path.basename(archive)} does not have the checksum in packaging/runtime.json, so it was not saved.`);
    mkdirSync(path.dirname(archive), { recursive: true });
    writeFileSync(archive, bytes);
  }
  return archive;
}

// Fills an empty folder with `app`, `runtime`, and the licence. The app finds its own Node.js by this arrangement (src/project/runtime.ts).
export async function fill(folder: string, kind: Kind) {
  const build = nodeIn[kind];
  const archive = await downloadNode(build);
  const inside = path.basename(archive).replace(/\.(zip|tar\.gz)$/, '');
  const app = path.join(folder, 'app');
  const node = path.join(folder, 'runtime');
  mkdirSync(app, { recursive: true });
  mkdirSync(node);
  const isWindows = build.startsWith('win-');
  await run(tar, [
    '-xf',
    archive,
    '-C',
    node,
    '--strip-components',
    isWindows ? '1' : '2',
    `${inside}/${isWindows ? 'node.exe' : 'bin/node'}`
  ]);
  await run(tar, ['-xf', archive, '-C', node, '--strip-components', '1', `${inside}/LICENSE`]);
  if (!isWindows) chmodSync(path.join(node, 'node'), 0o755);
  for (const item of ['server.ts', 'package.json', 'src', 'public']) {
    cpSync(path.join(root, item), path.join(app, item), { recursive: true, filter: file => path.basename(file) !== 'tsconfig.json' });
  }
  cpSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE'));
}
// An empty place for the files of one system, without anything of an earlier build.
export function fresh(name: string): string {
  const folder = path.join(dist, name);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  return folder;
}
// A person who extracts it owns the files, whoever has built them.
export async function pack(folder: string, output: string) {
  rmSync(output, { force: true });
  const owner =
    process.platform === 'darwin'
      ? ['--uid', '0', '--gid', '0', '--no-xattrs', '--no-mac-metadata']
      : ['--owner=0', '--group=0', '--numeric-owner'];
  await run(tar, [...owner, '-czf', output, '-C', path.dirname(folder), path.basename(folder)]);
}
