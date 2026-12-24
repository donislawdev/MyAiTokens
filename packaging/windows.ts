// The packages for Windows: a ZIP to extract and start, and an installer. Both hold the same files.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { windowsFolder } from '../src/values.ts';
import { dist, fill, fresh, packageFile, run, tar, version, type Processor } from './files.ts';

const icon = path.join(import.meta.dirname, 'app.ico');
const windows = windowsFolder();
// The folder that is in the ZIP, and that the installer copies.
export const files = path.join(dist, 'My AI Tokens');
export const program = 'MyAiTokens.exe';

export async function makeFiles(processor: Processor) {
  await fill(fresh('My AI Tokens'), `windows-${processor}.zip`);
  // The compiler is a part of Windows, and so is everything that the program made with it needs. The program itself runs on every processor.
  const about = path.join(dist, 'version.cs');
  writeFileSync(
    about,
    `[assembly: System.Reflection.AssemblyVersion("${version}.0")]\n[assembly: System.Reflection.AssemblyInformationalVersion("${version}")]\n`
  );
  await run(path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
    '/nologo',
    '/target:exe',
    '/optimize',
    `/win32icon:${icon}`,
    `/out:${path.join(files, program)}`,
    path.join(import.meta.dirname, 'launcher-windows.cs'),
    about
  ]);
  rmSync(about);
}

// The files of a ZIP that was made here or on GitHub, in the place where the installer looks for them.
export async function extract(zip: string) {
  rmSync(files, { recursive: true, force: true });
  await run(tar, ['-xf', zip, '-C', dist]);
}
export async function makeZip(processor: Processor) {
  const output = packageFile(`windows-${processor}.zip`);
  rmSync(output, { force: true });
  await run(tar, ['-a', '-cf', output, '--options', 'zip:compression-level=9', '-C', path.dirname(files), path.basename(files)]);
}

// Another version of WiX makes another installer from the same source. This is the last one without the maintenance fee of WiX 6 and later.
export const wixVersion = '5.0.2';
export function findWix(): string {
  const wix = path.join(homedir(), '.dotnet', 'tools', 'wix.exe');
  const install = `dotnet tool install --global wix --version ${wixVersion}`;
  if (!existsSync(wix)) {
    throw new Error(`The installer is made with WiX, which is not on this computer. With the .NET SDK installed, run:\n  ${install}`);
  }
  const found = execFileSync(wix, ['--version'], { encoding: 'utf8' }).trim().split('+')[0];
  if (found !== wixVersion) {
    throw new Error(
      `The installer is made with WiX ${wixVersion}, and this computer has ${found}. To replace it, run:\n  dotnet tool uninstall --global wix\n  ${install}`
    );
  }
  return wix;
}
export async function makeInstaller(processor: Processor, from = files, as = version, output = packageFile(`windows-${processor}.msi`)) {
  rmSync(output, { force: true });
  await run(findWix(), [
    'build',
    path.join(import.meta.dirname, 'installer.wxs'),
    '-arch',
    processor,
    '-pdbtype',
    'none',
    '-d',
    `Version=${as}`,
    '-d',
    `Files=${from}`,
    '-d',
    `Icon=${icon}`,
    '-o',
    output
  ]);
}
export async function makeWindows(processor: Processor) {
  await makeFiles(processor);
  await Promise.all([makeZip(processor), makeInstaller(processor)]);
}
