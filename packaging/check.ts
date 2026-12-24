// Starts what people download, the way they get it: nothing of this repository is used, and there is no Node.js on the search path.
//   npm run package && npm run check:package
// It looks at the packages for the system and the processor it runs on. With CHECK_INSTALLER=1 it also installs, updates, and removes the app
// on Windows. That needs an administrator and changes the computer, so it is meant for a machine that is thrown away afterwards, such as the
// one of the checks on GitHub. With CHECK_SIGNATURES=1 the packages have to be signed as well.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { runningVersion } from '../src/server/open-page.ts';
import { windowsFolder } from '../src/values.ts';
import { packageFile, run, tar, type Kind, type Processor } from './files.ts';
import { program as linuxProgram } from './linux.ts';
import { bundle, program as macProgram } from './macos.ts';
import { macProblems, packageProblems, powershell, signatureOf } from './signature.ts';
import { files, makeInstaller, program as windowsProgram } from './windows.ts';

const { platform } = process;
const onWindows = platform === 'win32';
const processor = process.arch as Processor;
const work = mkdtempSync(path.join(tmpdir(), 'my-ai-tokens-package-'));
const windows = windowsFolder();
const system = path.join(windows, 'System32');
const execute = promisify(execFile);
const pause = (time: number) => new Promise(resolve => setTimeout(resolve, time));
const started = new Set<number>();
async function stop(pid: number) {
  started.delete(pid);
  if (onWindows) await execute(path.join(system, 'taskkill.exe'), ['/pid', String(pid), '/T', '/F']).catch(() => {});
  else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* It has ended by itself. */
    }
  }
}
after(async () => {
  for (const pid of started) await stop(pid);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// A user of this computer who has no Node.js. `data` is where that user's programs keep their files.
function start(program: string, data: string) {
  const env = onWindows
    ? { SystemRoot: windows, PATH: `${system};${windows}`, TEMP: work, TMP: work, USERPROFILE: data, LOCALAPPDATA: data }
    : // This is all that an app in the Dock of macOS gets.
      {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: data,
        SHELL: platform === 'darwin' ? '/bin/zsh' : '/bin/sh',
        TMPDIR: work,
        MY_AI_TOKENS_NO_DIALOG: '1'
      };
  const child = spawn(program, ['--no-open'], { env, cwd: data, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', text => {
      said += text;
    });
  }
  started.add(child.pid!);
  const ended = once(child, 'close').then(([code]) => {
    started.delete(child.pid!);
    return { code: code as number, said };
  });
  const ready = async () => {
    for (const end = Date.now() + 30000; Date.now() < end; await pause(100)) {
      const address = /is ready at (http:\S+)/.exec(said)?.[1];
      if (address) return address;
      if (child.exitCode !== null) break;
    }
    throw new Error(`The app did not start. It said: ${said}`);
  };
  return { pid: child.pid!, ended, ready };
}
const folder = (name: string) => mkdtempSync(path.join(work, name));
const dataOf = (data: string) =>
  path.join(
    data,
    ...(platform === 'darwin' ? ['Library', 'Application Support'] : onWindows ? [] : ['.local', 'share']),
    'my-ai-tokens',
    'my-ai-tokens.sqlite'
  );

const packed: Partial<Record<NodeJS.Platform, Kind>> = {
  win32: `windows-${processor}.zip`,
  darwin: 'macos-arm64.tar.gz',
  linux: `linux-${processor}.tar.gz`
};
const archive = packageFile(packed[platform]!);
// Extracts the package like a person does, and says what to start.
async function extracted(place: string): Promise<string> {
  if (onWindows) {
    await powershell(
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:FROM, $env:TO)',
      { FROM: archive, TO: place }
    );
    return path.join(place, 'My AI Tokens', windowsProgram);
  }
  await run(tar, ['-xzf', archive, '-C', place]);
  return platform === 'darwin' ? path.join(place, bundle, macProgram) : path.join(place, 'my-ai-tokens', linuxProgram);
}

describe('the packages', { concurrency: true }, () => {
  // Windows and macOS also run the Node.js of another processor, and the wrong package would be looked at. GitHub says what it really has.
  test('these are the packages for this processor', { skip: !process.env.RUNNER_ARCH }, () => {
    assert.equal(process.arch, process.env.RUNNER_ARCH?.toLowerCase());
  });

  test('the app runs from any folder, on a computer without Node.js', async () => {
    // Spaces, a letter outside of ASCII, and characters that mean something to a shell.
    const data = folder('data-');
    const program = await extracted(folder("Pobrane & (łąka) $x '"));
    // Another program has the usual port. It hangs up on everybody, also on a page of the app that is still open in some browser.
    const other = createServer(socket => {
      socket.on('error', () => {});
      socket.destroy();
    }).listen(3210, '127.0.0.1');
    await Promise.race([once(other, 'listening'), once(other, 'error')]);
    const first = start(program, data);
    const address = await first.ready();
    assert.notEqual(address, 'http://127.0.0.1:3210');
    assert.equal(await runningVersion(address), manifest.version);
    const script = await (await fetch(`${address}/app.ts`)).text();
    assert.ok(script.includes('import ') && !script.includes('import type'), 'the page gets JavaScript');
    // A second start finds the first one, wherever it listens.
    const second = await start(program, data).ended;
    assert.equal(second.code, 0);
    assert.ok(second.said.includes(`already running at ${address}`), second.said);
    assert.ok(existsSync(dataOf(data)));
    await stop(first.pid);
    other.close();
    if (onWindows) return;
    // Whoever quits the app, or closes its terminal, leaves nothing running behind.
    assert.equal((await first.ended).code, 0);
    assert.equal(await runningVersion(address), null);
  });

  test('a program that has lost its files says so', async () => {
    const place = folder('alone-');
    const whole = await extracted(place);
    const alone = onWindows ? path.join(place, windowsProgram) : whole;
    // On Windows this is what happens to somebody who starts it from inside the ZIP.
    if (onWindows) cpSync(whole, alone);
    else {
      rmSync(platform === 'darwin' ? path.join(place, bundle, 'Contents/Resources/app/src') : path.join(path.dirname(whole), 'app'), {
        recursive: true
      });
    }
    const { code, said } = await start(alone, folder('data-')).ended;
    assert.equal(code, 1);
    assert.match(
      said,
      onWindows ? /extract the whole ZIP first/ : platform === 'darwin' ? /Cannot find module/ : /Keep this program in the folder/
    );
  });

  test('on Windows, the program says what it is', { skip: !onWindows }, async () => {
    const about = await powershell('$v = (Get-Item -LiteralPath $env:PROGRAM).VersionInfo; "$($v.ProductName) $($v.ProductVersion)"', {
      PROGRAM: path.join(files, windowsProgram)
    });
    assert.equal(about, `My AI Tokens ${manifest.version}`);
  });

  test('on Linux, a link in a folder of PATH starts the app', { skip: platform !== 'linux' }, async () => {
    const program = await extracted(folder('linked-'));
    const link = path.join(folder('bin-'), 'my-ai-tokens');
    symlinkSync(program, link);
    const linked = start(link, folder('data-'));
    assert.equal(await runningVersion(await linked.ready()), manifest.version);
    await stop(linked.pid);
  });

  // The real signature needs the certificate. This one shows that the app can be sealed the same way, and still runs with the rules that
  // Apple asks for.
  test('on macOS, the app can be signed', { skip: platform !== 'darwin' }, async () => {
    const program = await extracted(folder('signed-'));
    const app = path.join(program, '..', '..', '..');
    if (process.env.CHECK_SIGNATURES !== '1') await run('codesign', ['--force', '--options', 'runtime', '--sign', '-', app]);
    await run('codesign', ['--verify', '--strict', '--deep', app]);
    await run('plutil', ['-lint', path.join(app, 'Contents', 'Info.plist')]);
    const running = start(program, folder('data-'));
    assert.equal(await runningVersion(await running.ready()), manifest.version);
    await stop(running.pid);
  });

  test(
    'the packages are signed by us, and Node.js still by its authors',
    { skip: process.env.CHECK_SIGNATURES !== '1' || platform === 'linux' },
    async () => {
      if (platform === 'darwin') {
        return assert.deepEqual(await macProblems(path.join(await extracted(folder('trusted-')), '..', '..', '..')), []);
      }
      assert.deepEqual(
        await packageProblems({ program: path.join(files, windowsProgram), installer: packageFile(`windows-${processor}.msi`) }),
        []
      );
      assert.equal((await signatureOf(path.join(files, 'runtime', 'node.exe'))).status, 'Valid');
    }
  );

  test(
    'the installer puts the app in its place, updates it while it runs, and removes it without the data',
    { skip: !onWindows || process.env.CHECK_INSTALLER !== '1' },
    async () => {
      const [major, minor, patch] = manifest.version.split('.').map(Number);
      const next = `${major}.${minor}.${patch + 1}`;
      const newer = path.join(folder('newer-'), 'files');
      const update = path.join(work, 'update.msi');
      const data = folder('data-');
      const installer = packageFile(`windows-${processor}.msi`);
      cpSync(files, newer, { recursive: true });
      const about = path.join(newer, 'app', 'package.json');
      writeFileSync(about, readFileSync(about, 'utf8').replace(`"version": "${manifest.version}"`, `"version": "${next}"`));
      await makeInstaller(processor, newer, next, update);
      const msiexec = (...args: string[]) =>
        new Promise<number>(resolve =>
          execFile(path.join(system, 'msiexec.exe'), [...args, '/qn', '/norestart'], error => resolve(Number(error?.code ?? 0)))
        );
      // 3010: done, and a file that was in use goes away with the next restart of the computer.
      const done = (code: number) => assert.ok([0, 3010].includes(code), `msiexec ended with ${code}`);
      const installed = path.join(process.env.ProgramFiles!, 'My AI Tokens');
      const program = path.join(installed, windowsProgram);
      const shortcut = path.join(process.env.ProgramData!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'My AI Tokens.lnk');

      done(await msiexec('/i', installer));
      assert.ok(existsSync(program) && existsSync(shortcut));
      const old = start(program, data);
      const address = await old.ready();
      done(await msiexec('/i', update));
      // Whoever works in the old one can go on, with the page that belongs to it.
      assert.equal(await runningVersion(address), manifest.version);
      assert.equal((await fetch(`${address}/views/thread.ts`)).status, 200);
      const early = await start(program, data).ended;
      assert.equal(early.code, 1);
      assert.ok(early.said.includes(`Version ${manifest.version} is still running at ${address}`), early.said);
      await stop(old.pid);
      const updated = start(program, data);
      assert.equal(await runningVersion(await updated.ready()), next);
      await stop(updated.pid);

      assert.equal(await msiexec('/i', installer), 1603, 'an older version does not replace a newer one');
      assert.ok(readFileSync(path.join(installed, 'app', 'package.json'), 'utf8').includes(next));
      done(await msiexec('/x', update));
      assert.deepEqual([existsSync(program), existsSync(shortcut), existsSync(dataOf(data))], [false, false, true]);
    }
  );
});
