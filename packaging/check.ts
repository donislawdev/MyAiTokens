// Starts what people download, the way they get it: nothing of this repository is used, and there is no Node.js on the search path.
//   npm run package && npm run check:package
// With CHECK_INSTALLER=1 it also installs, updates, and removes the app. That needs an administrator and changes the computer, so it is
// meant for a machine that is thrown away afterwards, such as the one of the checks on GitHub. With CHECK_SIGNATURES=1 the packages have to be
// signed as well.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { runningVersion } from '../src/server/open-page.ts';
import { files, makeInstaller, packageName } from './build.ts';
import { packageProblems, powershell, signatureOf } from './signature.ts';

const work = mkdtempSync(path.join(tmpdir(), 'my-ai-tokens-package-')), windows = process.env.SystemRoot || 'C:\\Windows', system = path.join(windows, 'System32');
const started = new Set<number>();
const stop = async (pid: number) => { started.delete(pid); await promisify(execFile)(path.join(system, 'taskkill.exe'), ['/pid', String(pid), '/T', '/F']).catch(() => {}); };
after(async () => { for (const pid of started) await stop(pid); rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

// A user of this computer who has no Node.js. `data` is where that user's programs keep their files.
function start(program: string, data: string) {
  const env = { SystemRoot: windows, PATH: `${system};${windows}`, TEMP: work, TMP: work, USERPROFILE: data, LOCALAPPDATA: data };
  const child = spawn(program, ['--no-open'], { env, cwd: data, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { said += text; });
  started.add(child.pid!);
  const ended = once(child, 'close').then(([code]) => { started.delete(child.pid!); return { code: code as number, said }; });
  const ready = async () => {
    for (const end = Date.now() + 30000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) {
      const address = /is ready at (http:\S+)/.exec(said)?.[1];
      if (address) return address;
      if (child.exitCode !== null) break;
    }
    throw new Error(`The app did not start. It said: ${said}`);
  };
  return { pid: child.pid!, ended, ready };
}
const folder = (name: string) => mkdtempSync(path.join(work, name));
const dataOf = (data: string) => path.join(data, 'my-ai-tokens', 'my-ai-tokens.sqlite');

describe('the packages', { concurrency: true, skip: process.platform !== 'win32' }, () => {
  test('the ZIP runs from any folder, on a computer without Node.js', async () => {
    // Spaces, a letter outside of ASCII, and characters that mean something to a shell.
    const place = folder('Pobrane & (łąka) '), data = folder('data-');
    await powershell('Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:FROM, $env:TO)', { FROM: packageName('zip'), TO: place });
    const program = path.join(place, 'My AI Tokens', 'MyAiTokens.exe');
    // Another program has the usual port. It hangs up on everybody, also on a page of the app that is still open in some browser.
    const other = createServer(socket => { socket.on('error', () => {}); socket.destroy(); }).listen(3210, '127.0.0.1');
    await Promise.race([once(other, 'listening'), once(other, 'error')]);
    const first = start(program, data), address = await first.ready();
    assert.notEqual(address, 'http://127.0.0.1:3210');
    assert.equal(await runningVersion(address), manifest.version);
    const script = await (await fetch(`${address}/app.ts`)).text();
    assert.ok(script.includes('import ') && !script.includes('import type'), 'the page gets JavaScript');
    // A second start finds the first one, wherever it listens.
    const second = await start(program, data).ended;
    assert.equal(second.code, 0); assert.ok(second.said.includes(`already running at ${address}`), second.said);
    assert.ok(existsSync(dataOf(data)));
    await stop(first.pid);
    other.close();

    const about = await powershell('$v = (Get-Item -LiteralPath $env:PROGRAM).VersionInfo; "$($v.ProductName) $($v.ProductVersion)"', { PROGRAM: program });
    assert.equal(about, `My AI Tokens ${manifest.version}`);
    // Started from inside the ZIP, the program is alone.
    const alone = path.join(folder('alone-'), 'MyAiTokens.exe');
    cpSync(program, alone);
    const lost = await start(alone, data).ended;
    assert.equal(lost.code, 1); assert.match(lost.said, /extract the whole ZIP first/);
  });

  test('the program and the installer are signed by us, and Node.js still by its authors', { skip: process.env.CHECK_SIGNATURES !== '1' }, async () => {
    assert.deepEqual(await packageProblems({ program: path.join(files, 'MyAiTokens.exe'), installer: packageName('msi') }), []);
    assert.equal((await signatureOf(path.join(files, 'runtime', 'node.exe'))).status, 'Valid');
  });

  test('the installer puts the app in its place, updates it while it runs, and removes it without the data', { skip: process.env.CHECK_INSTALLER !== '1' }, async () => {
    const [major, minor, patch] = manifest.version.split('.').map(Number), next = `${major}.${minor}.${patch + 1}`;
    const newer = path.join(folder('newer-'), 'files'), update = path.join(work, 'update.msi'), data = folder('data-');
    cpSync(files, newer, { recursive: true });
    const about = path.join(newer, 'app', 'package.json');
    writeFileSync(about, readFileSync(about, 'utf8').replace(`"version": "${manifest.version}"`, `"version": "${next}"`));
    await makeInstaller(newer, next, update);
    const msiexec = (...args: string[]) => new Promise<number>(resolve => execFile(path.join(system, 'msiexec.exe'), [...args, '/qn', '/norestart'], error => resolve(Number(error?.code ?? 0))));
    // 3010: done, and a file that was in use goes away with the next restart of the computer.
    const done = (code: number) => assert.ok([0, 3010].includes(code), `msiexec ended with ${code}`);
    const installed = path.join(process.env.ProgramFiles!, 'My AI Tokens'), program = path.join(installed, 'MyAiTokens.exe');
    const shortcut = path.join(process.env.ProgramData!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'My AI Tokens.lnk');

    done(await msiexec('/i', packageName('msi')));
    assert.ok(existsSync(program) && existsSync(shortcut));
    const old = start(program, data), address = await old.ready();
    done(await msiexec('/i', update));
    // Whoever works in the old one can go on, with the page that belongs to it.
    assert.equal(await runningVersion(address), manifest.version);
    assert.equal((await fetch(`${address}/views/thread.ts`)).status, 200);
    const early = await start(program, data).ended;
    assert.equal(early.code, 1); assert.ok(early.said.includes(`Version ${manifest.version} is still running at ${address}`), early.said);
    await stop(old.pid);
    const updated = start(program, data);
    assert.equal(await runningVersion(await updated.ready()), next);
    await stop(updated.pid);

    assert.equal(await msiexec('/i', packageName('msi')), 1603, 'an older version does not replace a newer one');
    assert.ok(readFileSync(path.join(installed, 'app', 'package.json'), 'utf8').includes(next));
    done(await msiexec('/x', update));
    assert.deepEqual([existsSync(program), existsSync(shortcut), existsSync(dataOf(data))], [false, false, true]);
  });
});
