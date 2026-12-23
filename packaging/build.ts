// Makes what people download for Windows: a ZIP to extract and start, and an installer. Both hold the same files. The app is there as it
// is in this repository, beside an unchanged Node.js from nodejs.org, so nothing has to be installed first.
//   npm run package                        everything, into dist/
//   node packaging/build.ts files          only the files, so that MyAiTokens.exe can be signed before the next step
//   node packaging/build.ts packages       the ZIP and the installer, made of those files
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import runtime from './runtime.json' with { type: 'json' };

const root = path.join(import.meta.dirname, '..'), dist = path.join(root, 'dist'), icon = path.join(import.meta.dirname, 'app.ico');
const windows = process.env.SystemRoot || 'C:\\Windows', tar = path.join(windows, 'System32', 'tar.exe');
// The folder that is in the ZIP, and that the installer copies.
export const files = path.join(dist, 'My AI Tokens');
export const packageName = (kind: 'zip' | 'msi') => path.join(dist, `MyAiTokens-v${manifest.version}-windows-x64.${kind}`);
const run = (program: string, args: string[]) => new Promise<void>((resolve, reject) => {
  const child = spawn(program, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(program)} ended with ${code}. What it said is above.`)));
});

// Node.js as nodejs.org publishes it. The checksum in runtime.json comes from SHASUMS256.txt of that version, and nothing else is used.
async function downloadRuntime(): Promise<{ archive: string; name: string }> {
  const name = `node-v${runtime.version}-win-x64`, archive = path.join(dist, 'downloads', `${name}.zip`);
  const isRight = () => existsSync(archive) && createHash('sha256').update(readFileSync(archive)).digest('hex') === runtime.sha256;
  if (!isRight()) {
    const answer = await fetch(`https://nodejs.org/dist/v${runtime.version}/${name}.zip`);
    if (!answer.ok) throw new Error(`nodejs.org answered ${answer.status} for ${name}.zip`);
    mkdirSync(path.dirname(archive), { recursive: true });
    writeFileSync(archive, new Uint8Array(await answer.arrayBuffer()));
    if (!isRight()) { rmSync(archive); throw new Error(`${name}.zip does not have the checksum in packaging/runtime.json, so it was deleted.`); }
  }
  return { archive, name };
}

export async function makeFiles() {
  const { archive, name } = await downloadRuntime(), app = path.join(files, 'app'), node = path.join(files, 'runtime');
  rmSync(files, { recursive: true, force: true });
  mkdirSync(app, { recursive: true }); mkdirSync(node);
  await run(tar, ['-xf', archive, '-C', node, '--strip-components', '1', `${name}/node.exe`, `${name}/LICENSE`]);
  for (const item of ['server.ts', 'package.json', 'src', 'public']) cpSync(path.join(root, item), path.join(app, item), { recursive: true, filter: file => path.basename(file) !== 'tsconfig.json' });
  cpSync(path.join(root, 'LICENSE'), path.join(files, 'LICENSE'));

  // The compiler is a part of Windows, and so is everything that the program made with it needs.
  const version = path.join(dist, 'version.cs');
  writeFileSync(version, `[assembly: System.Reflection.AssemblyVersion("${manifest.version}.0")]\n[assembly: System.Reflection.AssemblyInformationalVersion("${manifest.version}")]\n`);
  await run(path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/target:exe', '/optimize', `/win32icon:${icon}`, `/out:${path.join(files, 'MyAiTokens.exe')}`, path.join(import.meta.dirname, 'launcher.cs'), version]);
  rmSync(version);
}

export async function makeZip(output = packageName('zip')) {
  rmSync(output, { force: true });
  await run(tar, ['-a', '-cf', output, '--options', 'zip:compression-level=9', '-C', path.dirname(files), path.basename(files)]);
}

// Another version of WiX makes another installer from the same source. This is the last one without the maintenance fee of WiX 6 and later.
export const wixVersion = '5.0.2';
function findWix(): string {
  const wix = path.join(homedir(), '.dotnet', 'tools', 'wix.exe'), install = `dotnet tool install --global wix --version ${wixVersion}`;
  if (!existsSync(wix)) throw new Error(`The installer is made with WiX, which is not on this computer. With the .NET SDK installed, run:\n  ${install}`);
  const version = execFileSync(wix, ['--version'], { encoding: 'utf8' }).trim().split('+')[0];
  if (version !== wixVersion) throw new Error(`The installer is made with WiX ${wixVersion}, and this computer has ${version}. To replace it, run:\n  dotnet tool uninstall --global wix\n  ${install}`);
  return wix;
}
export async function makeInstaller(from = files, version = manifest.version, output = packageName('msi')) {
  rmSync(output, { force: true });
  await run(findWix(), ['build', path.join(import.meta.dirname, 'installer.wxs'), '-arch', 'x64', '-pdbtype', 'none', '-d', `Version=${version}`, '-d', `Files=${from}`, '-d', `Icon=${icon}`, '-o', output]);
}

if (import.meta.main) {
  const [step = 'all', ...more] = process.argv.slice(2);
  try {
    if (process.platform !== 'win32') throw new Error('The packages for Windows are made on Windows.');
    if (!['all', 'files', 'packages'].includes(step) || more.length) throw new Error('Say "files", "packages", or nothing for both.');
    if (step !== 'packages') await makeFiles();
    if (step !== 'files') {
      if (!existsSync(path.join(files, 'MyAiTokens.exe'))) throw new Error('There are no files to pack yet. Run this with "files" first.');
      await Promise.all([makeZip(), makeInstaller()]);
      console.log(`\n${packageName('zip')}\n${packageName('msi')}`);
    } else console.log(`\n${files}`);
  } catch (error) { console.error(`\n${error instanceof Error ? error.message : error}\n`); process.exitCode = 1; }
}
