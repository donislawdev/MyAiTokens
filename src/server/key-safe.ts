// The place where the system of this computer keeps secrets. The app keeps one text there, which holds all saved keys.
// Every system brings a program for it. The text goes to that program through its input, because other programs can read command lines.
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { appName } from '../../public/core/brand.ts';
import { capture, desktopEnvironment } from '../project/commands.ts';
import { replaceFile } from '../project/disk.ts';
import { windowsPowerShell } from '../project/programs.ts';
import type { SafeKind } from '../types.ts';
import { errorCode } from '../values.ts';

export interface KeySafe {
  kind: SafeKind;
  // Null when nothing is saved. Throws when something is there and cannot be read, or when this computer has no such place.
  read: () => Promise<string | null>;
  // An empty text removes what is saved.
  write: (text: string) => Promise<void>;
}
// There is nothing to keep a key in, for example no keyring on a Linux server.
export class NoSafe extends Error {}

// Long enough for somebody who has to unlock it first.
const patience = 60000;
const run = (executable: string, args: string[], input = '') =>
  capture(executable, args, homedir(), { timeout: patience, maxBytes: 1e6, input, errorsApart: true, env: desktopEnvironment() });
// What the program said stays out of the message: it could repeat a part of what it was given.
const failed = (what: string, code: number | null) => new Error(`The saved keys could not be ${what} (code ${code ?? 'none'}).`);
const encode = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const decode = (text: string) => Buffer.from(text.trim(), 'base64').toString('utf8');

// Windows encrypts a text for the account that is signed in, and the app keeps the result in a file. On another computer or in another
// account the file is of no use.
export function windowsSafe(folder: string, windows?: string): KeySafe {
  const file = path.join(folder, 'keys.dat');
  const convert = async (what: string, script: string, input: string) => {
    const { code, output } = await run(...windowsPowerShell(`$text = @($input) -join ''; ${script}`, windows), input);
    if (code !== 0 || !output.trim()) throw failed(what, code);
    return output.trim();
  };
  return {
    kind: 'windows',
    async read() {
      const locked = await fs.readFile(file, 'utf8').catch(error => {
        if (errorCode(error) === 'ENOENT') return null;
        throw error;
      });
      return locked === null
        ? null
        : decode(
            await convert(
              'read',
              "(New-Object pscredential 'x', (ConvertTo-SecureString $text)).GetNetworkCredential().Password",
              locked.trim()
            )
          );
    },
    async write(text) {
      if (!text) {
        await fs.rm(file, { force: true });
        return;
      }
      const locked = await convert('saved', 'ConvertFrom-SecureString (ConvertTo-SecureString $text -AsPlainText -Force)', encode(text));
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, locked, { flag: 'wx', mode: 0o600 });
        await replaceFile(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    }
  };
}

// The Keychain. `keychain` names another one than the usual one of the account. The tests use one of their own.
export function macSafe(keychain = ''): KeySafe {
  const program = '/usr/bin/security';
  const item = ['-s', appName, '-a', 'keys'];
  const place = keychain ? [keychain] : [];
  const missing = 44;
  const escapeMark = String.raw`\$&`;
  const quote = (text: string) => `"${text.replace(/["\\]/g, escapeMark)}"`;
  const read = async () => {
    const { code, output } = await run(program, ['find-generic-password', ...item, '-w', ...place]);
    if (code === missing) return null;
    if (code !== 0) throw failed('read', code);
    return decode(output);
  };
  return {
    kind: 'macos',
    read,
    async write(text) {
      if (!text) {
        const { code } = await run(program, ['delete-generic-password', ...item, ...place]);
        if (code !== 0 && code !== missing) throw failed('removed', code);
        return;
      }
      // -U replaces what is there. With -i the program reads the command from its input, and does not always say when it failed.
      const { code } = await run(
        program,
        ['-i'],
        `${['add-generic-password', '-U', ...item.map(quote), '-w', encode(text), ...place.map(quote)].join(' ')}\n`
      );
      if (code !== 0 || (await read()) !== text) throw failed('saved', code);
    }
  };
}

// The keyring of a Linux desktop, such as GNOME Keyring or KWallet, through secret-tool of libsecret.
export function linuxSafe(program = 'secret-tool'): KeySafe {
  const item = ['application', 'my-ai-tokens'];
  const ask = async (args: string[], input?: string) => {
    const answer = await run(program, args, input).catch(error => {
      if (errorCode(error) === 'ENOENT') throw new NoSafe('The program secret-tool is not installed.');
      throw error;
    });
    // It has no code of its own for a missing keyring, and says nothing when there is simply no such secret.
    if (answer.code !== 0 && /org\.freedesktop\.(secrets|DBus)|D-Bus|DBUS/i.test(answer.errors)) throw new NoSafe('No keyring is running.');
    return answer;
  };
  return {
    kind: 'linux',
    async read() {
      const { code, output, errors } = await ask(['lookup', ...item]);
      if (code === 0) return decode(output);
      // A keyring that nobody unlocked answers in the same way as one without such a secret. Only the search tells them apart.
      if (errors.trim() || (await ask(['search', ...item])).output.trim()) throw failed('read', code);
      return null;
    },
    async write(text) {
      const { code, errors } = text ? await ask(['store', `--label=${appName}`, ...item], encode(text)) : await ask(['clear', ...item]);
      if (code !== 0 && (text || errors.trim())) throw failed(text ? 'saved' : 'removed', code);
    }
  };
}

export const systemSafe = (folder: string): KeySafe =>
  process.platform === 'win32' ? windowsSafe(folder) : process.platform === 'darwin' ? macSafe() : linuxSafe();
