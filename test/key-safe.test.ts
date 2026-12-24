// Saved keys: what the system is given, what happens without a safe or with a broken one, and that no key shows up anywhere else.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { androidSafe, linuxSafe, macSafe, NoSafe, windowsSafe, type KeySafe } from '../src/server/key-safe.ts';
import { windowsPowerShell } from '../src/project/programs.ts';
import { onlineProviders, providers } from '../src/providers/registry.ts';
import { Connections } from '../src/server/connection.ts';
import { SavedKeys } from '../src/server/saved-keys.ts';
import { appFixture, fixture } from './support/app.ts';
import { memorySafe } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

const [first, second] = onlineProviders;
const connect = (safe: KeySafe | null, environment = {}) =>
  new Connections(environment, {
    clients: Object.fromEntries(
      providers.map(({ id }) => [
        id,
        {
          models: async () => [],
          count: async () => ({ tokens: 1 }),
          message: async () => assert.fail('Nothing is sent here.')
        }
      ])
    ),
    saved: new SavedKeys(safe)
  });
const enter = async (connections: Connections, provider: string, key: string) => (await connections.check({ provider, key })).use();
const sources = (connections: Connections) =>
  connections
    .summary()
    .slice(0, 2)
    .map(provider => (provider.local ? null : provider.keySource));

test('a remembered key is there after the next start, and a forgotten one is not', async () => {
  const safe = memorySafe();
  const before = connect(safe);
  await before.openSaved();
  await enter(before, first.id, 'first-secret-key');
  await enter(before, second.id, 'second-secret-key');
  assert.deepEqual(sources(before), ['memory', 'memory']);
  assert.equal(safe.text, null);
  assert.equal(await before.remember(first.id, true), true);
  assert.equal(await before.remember(second.id, true), true);
  assert.deepEqual(sources(before), ['safe', 'safe']);
  // Asking for the same again does not start a program for nothing.
  assert.equal(await before.remember(first.id, true), true);
  assert.equal(safe.writes, 2);

  const after = connect(safe);
  await after.openSaved();
  assert.deepEqual(sources(after), ['safe', 'safe']);
  assert.ok(!JSON.stringify([after.summary(), after.saved.summary()]).includes('secret-key'));
  assert.equal(await after.remember(first.id, false), true);
  assert.deepEqual(sources(after), ['memory', 'safe']);
  after.disconnect(second.id);
  assert.equal(await after.remember(second.id, false), true);
  // Nothing is left behind, not even an empty list.
  assert.equal(safe.text, null);
});

test('a key from the environment goes before a saved one, and is never saved', async () => {
  const safe = memorySafe(JSON.stringify({ version: 1, keys: { [first.id]: { key: 'saved-secret-key', workspace: '' } } }));
  const connections = connect(safe, { [first.environment.key]: 'key-from-environment' });
  await connections.openSaved();
  assert.equal(sources(connections)[0], 'environment');
  await assert.rejects(connections.remember(first.id, true), /starts with that one/);
  await assert.rejects(connections.remember(second.id, true), /Connect your .+ API key first/);
  assert.equal(safe.writes, 0);
});

test('a safe that is missing or broken is reported, and the key works until the app is closed', async () => {
  const none = connect({
    kind: 'linux',
    read: async () => {
      throw new NoSafe('none');
    },
    write: async () => assert.fail('There is nothing to write to.')
  });
  await none.openSaved();
  await enter(none, first.id, 'first-secret-key');
  assert.deepEqual(none.saved.summary(), { kind: 'linux', state: 'none' });
  assert.equal(await none.remember(first.id, true), false);
  assert.equal(sources(none)[0], 'memory');
  assert.equal(await none.remember(first.id, false), true);

  const safe = memorySafe();
  const broken = connect(safe);
  safe.broken = 'locked';
  await broken.openSaved();
  await enter(broken, first.id, 'first-secret-key');
  assert.equal(broken.saved.summary().state, 'unreadable');
  assert.equal(await broken.remember(first.id, true), false);
  assert.equal(sources(broken)[0], 'memory');
  // Unlocked in the meantime: what was there stays, next to the new key.
  safe.broken = '';
  safe.text = JSON.stringify({
    version: 2,
    keys: { [second.id]: { key: 'second-secret-key' }, 'a provider of tomorrow': { key: 'later' } }
  });
  assert.equal(await broken.remember(first.id, true), true);
  assert.deepEqual(Object.keys(JSON.parse(safe.text!).keys), [second.id, 'a provider of tomorrow', first.id]);
});

test('fuzz: whatever is found in the safe, the app starts, and it uses only what looks like a key', async () => {
  const pieces = [
    '{',
    '}',
    '"keys"',
    ':',
    '[',
    ']',
    'null',
    '1',
    '""',
    `"${first.id}"`,
    '"key"',
    '"workspace"',
    '"abc"',
    ',',
    '__proto__',
    '\u0000',
    '\u017c'
  ];
  const whole = [
    'null',
    '[]',
    '{}',
    '{"keys":null}',
    '{"keys":[]}',
    `{"keys":{"${first.id}":"text"}}`,
    `{"keys":{"${first.id}":{"key":5}}}`,
    '{"keys":{"__proto__":{"key":"abc"}}}'
  ];
  const texts: string[] = [...whole];
  await fuzz(random => {
    texts.push(Array.from({ length: random.between(0, 14) }, () => random.pick(pieces)).join(''));
  });
  assert.ok(texts.length > 200);
  for (const text of texts) {
    const saved = new SavedKeys(memorySafe(text));
    await saved.open();
    assert.ok(['ready', 'unreadable'].includes(saved.summary().state), text);
    const auth = saved.of(first.id);
    assert.ok(auth === null || (typeof auth.key === 'string' && auth.key.length > 0 && typeof auth.workspace === 'string'), text);
    assert.equal(saved.of('toString'), null);
  }
});

test('the page can save a key and forget it, and neither the database nor an answer contains it', async t => {
  const safe = memorySafe();
  const app = await appFixture(t, { withKey: false, safe: () => safe });
  await app.openSavedKeys();
  const key = 'page-secret-key';
  const answer = await (await app.request('/api/connection', { provider: first.id, key, remember: true })).json();
  assert.equal(answer.saved, true);
  assert.ok(safe.text?.includes(key));
  const state = await (await app.request('/api/state')).json();
  assert.equal(state.providers[0].keySource, 'safe');
  assert.deepEqual(state.savedKeys, { kind: 'windows', state: 'ready' });
  assert.ok(!JSON.stringify([answer, state]).includes(key));
  // Everything the database holds, because its files are locked while the app runs.
  const { db } = app.store;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  assert.ok(tables.length > 3);
  assert.ok(!JSON.stringify(tables.map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all())).includes(key));
  assert.equal((await app.request('/api/connection/remember', { provider: first.id })).status, 400);
  assert.equal((await (await app.request('/api/disconnect', { provider: first.id })).json()).saved, true);
  assert.equal(safe.text, null);
});

// What a person could have in a key, and what a shell or a command line would change.
const difficult = JSON.stringify({
  version: 1,
  keys: {
    one: { key: `quotes " ' and \\ $HOME %PATH% \` ; & | \u0142\u00f3d\u017a`, workspace: '' },
    two: { key: 'x'.repeat(1500), workspace: '' }
  }
});
async function check(safe: KeySafe) {
  assert.equal(await safe.read(), null);
  await safe.write(difficult);
  assert.equal(await safe.read(), difficult);
  await safe.write('second');
  assert.equal(await safe.read(), 'second');
  await safe.write('');
  assert.equal(await safe.read(), null);
  await safe.write('');
}
test('Windows encrypts the keys, and a damaged file is reported', { skip: process.platform !== 'win32' && 'only on Windows' }, async t => {
  const folder = await fixture(t);
  const safe = windowsSafe(folder);
  const file = path.join(folder, 'keys.dat');
  await Promise.all([check(safe), assert.rejects(windowsSafe(folder, path.join(folder, 'no-windows-here')).write('text'))]);
  await safe.write('a-secret-text');
  const written = await fs.readFile(file, 'latin1');
  for (const shape of ['a-secret-text', Buffer.from('a-secret-text').toString('base64'), Buffer.from('a-secret-text').toString('hex')]) {
    assert.ok(!written.includes(shape));
  }
  assert.deepEqual(readdirSync(folder), ['keys.dat']);
  await Promise.all(
    ['', 'not encrypted at all', written.slice(0, -40), `'; Write-Output stolen; '`].map(async (text, index) => {
      const other = path.join(folder, String(index));
      await fs.mkdir(other);
      await fs.writeFile(path.join(other, 'keys.dat'), text);
      await assert.rejects(
        windowsSafe(other).read(),
        error => error instanceof Error && !(error instanceof NoSafe) && !error.message.includes('stolen'),
        text.slice(0, 20)
      );
    })
  );
  // Modules that somebody installed are not even looked at: one of them could have the name of a command that gets the keys.
  const [program, args] = windowsPowerShell('"$env:PSModulePath|$((Get-Command ConvertTo-SecureString).Module.ModuleBase)|$PSHOME"');
  const [searched, used, home] = execFileSync(program, args, { encoding: 'utf8' }).trim().toLowerCase().split('|');
  assert.equal(searched, `${home}\\modules`);
  assert.ok(used.startsWith(home), used);
});
test('the Keychain keeps the keys', { skip: process.platform !== 'darwin' && 'only on macOS' }, async t => {
  // One of its own, so the test never sees the keychain of the person who runs it.
  const keychain = path.join(await fixture(t), 'test "one".keychain-db');
  const security = (...args: string[]) => execFileSync('/usr/bin/security', args, { stdio: 'pipe' });
  security('create-keychain', '-p', 'test', keychain);
  try {
    security('unlock-keychain', '-p', 'test', keychain);
    await check(macSafe(keychain));
  } finally {
    security('delete-keychain', keychain);
  }
  await assert.rejects(macSafe(keychain).write('text'));
});
test(
  'the keyring of a Linux desktop gets the text through the input, and its absence is recognized',
  { skip: process.platform === 'win32' && 'not on Windows' },
  async t => {
    const folder = await fixture(t);
    const kept = path.join(folder, 'kept');
    const seen = path.join(folder, 'arguments');
    const program = async (name: string, script: string) => {
      const file = path.join(folder, name);
      await fs.writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      return file;
    };
    await check(
      linuxSafe(
        await program(
          'keyring',
          `echo "$@" >> '${seen}'\ncase "$1" in store) cat > '${kept}';; lookup) [ -f '${kept}' ] && cat '${kept}';; clear) [ -f '${kept}' ] && rm '${kept}';; search) ;; esac`
        )
      )
    );
    assert.ok(!(await fs.readFile(seen, 'utf8')).includes(Buffer.from('second').toString('base64')));
    await assert.rejects(linuxSafe(path.join(folder, 'missing')).read(), NoSafe);
    await assert.rejects(
      linuxSafe(await program('no-bus', "echo 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY' >&2; exit 1")).read(),
      NoSafe
    );
    // Neither of these may look like a keyring without keys, because then the next key would replace the saved ones.
    for (const [name, script] of [
      ['failed', "echo 'secret-tool: Object does not exist at path' >&2; exit 1"],
      ['locked', 'case "$1" in search) echo \'[/1]\';; *) exit 1;; esac']
    ]) {
      await assert.rejects(linuxSafe(await program(name, script)).read(), error => !(error instanceof NoSafe), name);
    }
  }
);

test('the file of a phone opens only with its own key, and a damaged one is an error and never other text', async t => {
  const folder = await fixture(t);
  const file = path.join(folder, 'keys.dat');
  const key = randomBytes(32);
  const safe = androidSafe(folder, key);
  assert.equal(await safe.read(), null);
  await safe.write('first-secret-key');
  assert.equal(await safe.read(), 'first-secret-key');
  const locked = await fs.readFile(file, 'utf8');
  assert.ok(!Buffer.from(locked, 'base64').includes('first-secret'));
  await assert.rejects(androidSafe(folder, randomBytes(32)).read());
  for (const bytes of [0, 1, 12, 27, 28]) {
    await fs.writeFile(file, Buffer.from(locked, 'base64').subarray(0, bytes).toString('base64'));
    await assert.rejects(safe.read(), `${bytes} bytes`);
  }
  await fuzz(async random => {
    const broken = Buffer.from(locked, 'base64');
    broken[random.between(0, broken.length - 1)] ^= random.between(1, 255);
    await fs.writeFile(file, broken.toString('base64'));
    await assert.rejects(safe.read());
  });
  await safe.write('');
  assert.deepEqual(readdirSync(folder), []);
});
