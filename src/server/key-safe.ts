// The place where the system of this computer keeps secrets. The app keeps one text there, which holds all saved keys.
// Every system brings a program for it. The text goes to that program through its input, because other programs can read command lines.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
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

// For a system that only keeps the key to a text: the text itself is in a file beside the data, which is of no use without that system.
function lockedFile(
  folder: string,
  { lock, unlock }: Record<'lock' | 'unlock', (text: string) => Promise<string>>
): Pick<KeySafe, 'read' | 'write'> {
  const file = path.join(folder, 'keys.dat');
  return {
    async read() {
      const locked = await fs.readFile(file, 'utf8').catch(error => {
        if (errorCode(error) === 'ENOENT') return null;
        throw error;
      });
      return locked === null ? null : unlock(locked.trim());
    },
    async write(text) {
      if (!text) {
        await fs.rm(file, { force: true });
        return;
      }
      const locked = await lock(text);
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

// Windows encrypts the text for the account that is signed in.
export function windowsSafe(folder: string, windows?: string): KeySafe {
  const convert = async (what: string, script: string, input: string) => {
    const { code, output } = await run(...windowsPowerShell(`$text = @($input) -join ''; ${script}`, windows), input);
    if (code !== 0 || !output.trim()) throw failed(what, code);
    return output.trim();
  };
  return {
    kind: 'windows',
    ...lockedFile(folder, {
      lock: text => convert('saved', 'ConvertFrom-SecureString (ConvertTo-SecureString $text -AsPlainText -Force)', encode(text)),
      unlock: async locked =>
        decode(
          await convert('read', "(New-Object pscredential 'x', (ConvertTo-SecureString $text)).GetNetworkCredential().Password", locked)
        )
    })
  };
}

// The Keystore of Android gives its secrets only to the app itself, not to a program that the app has started. So the app around this one
// asks it, and hands over a key for the file. It is 32 bytes long.
export function androidSafe(folder: string, key: Uint8Array): KeySafe {
  const method = 'aes-256-gcm';
  const lengths = { start: 12, seal: 16 };
  return {
    kind: 'android',
    ...lockedFile(folder, {
      async lock(text) {
        const start = randomBytes(lengths.start);
        const cipher = createCipheriv(method, key, start);
        const locked = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
        return Buffer.concat([start, cipher.getAuthTag(), locked]).toString('base64');
      },
      async unlock(text) {
        const bytes = Buffer.from(text, 'base64');
        const from = lengths.start + lengths.seal;
        const decipher = createDecipheriv(method, key, bytes.subarray(0, lengths.start), { authTagLength: lengths.seal });
        decipher.setAuthTag(bytes.subarray(lengths.start, from));
        return Buffer.concat([decipher.update(bytes.subarray(from)), decipher.final()]).toString('utf8');
      }
    })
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
