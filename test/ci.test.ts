// What the checks on GitHub decide by themselves.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isNewer, missedUpdates, pinned, tools } from '../.github/scripts/outdated.ts';
import { decide, type Report } from '../.github/scripts/semgrep-gate.ts';

const root = path.join(import.meta.dirname, '..'), read = (file: string) => readFileSync(path.join(root, file), 'utf8');

test('a scan stops a change for what is serious, for what nobody knows yet, and for a rule that did not run', () => {
  const report = (severity: string | undefined, more: Report = {}): Report => ({ results: [{ check_id: 'x', path: 'a.ts', start: { line: 3 }, extra: { severity, message: 'Bad\n  thing' } }], paths: { scanned: ['a.ts'] }, ...more });
  for (const severity of ['ERROR', 'high', 'CRITICAL', 'SOMETHING NEW', undefined]) assert.equal(decide(report(severity)).stops.length, 1, severity);
  for (const severity of ['WARNING', 'info', 'MEDIUM']) assert.deepEqual([decide(report(severity)).stops.length, decide(report(severity)).notes.length], [0, 1], severity);
  assert.match(decide(report('ERROR')).stops[0], /^a\.ts:3 \[ERROR\] x: Bad thing$/);
  assert.equal(decide(report('INFO', { errors: [{ level: 'warn', type: 'Timeout' }] })).stops.length, 0);
  assert.match(decide(report('INFO', { errors: [{ level: 'error', type: 'Syntax' }] })).stops[0], /could not run: Syntax/);
  // Nothing found because nothing was read.
  for (const empty of [{}, { results: [] }, { results: [], paths: {} }, { results: [], paths: { scanned: [] } }]) assert.throws(() => decide(empty), /read no file/);
});

test('a missed security update of the bundled Node.js is found, and the tools are pinned where the check looks', () => {
  const release = (version: string, security = false) => ({ version, date: '2026-12-01', security }), all = [release('v27.0.0', true), release('v26.16.0'), release('v26.15.10', true), release('v26.15.2'), release('v26.9.0', true)];
  assert.deepEqual(missedUpdates('26.15.2', all), { security: ['v26.15.10 of 2026-12-01'], other: ['v26.16.0 of 2026-12-01'] });
  assert.deepEqual(missedUpdates('26.16.0', all), { security: [], other: [] });
  assert.throws(() => missedUpdates('26.15.3', all), /does not list/);
  assert.deepEqual([isNewer('v1.10.0', '1.9.9'), isNewer('1.9.9', 'v1.10.0'), isNewer('2.0', '2.0')], [true, false, false]);
  for (const tool of tools) { assert.match(pinned(tool, read(tool.file)), /^\d+\.\d+\.\d+$/); assert.throws(() => pinned(tool, ''), /not where it should be/); }
});

test('every action is pinned to a commit, and no workflow may write unless a job says so', () => {
  const unpinned = (text: string) => [...text.matchAll(/^\s*(?:- )?uses: (.*)$/gm)].map(([, action]) => action).filter(action => !/^[\w./-]+@[0-9a-f]{40} # v[\d.]+$/.test(action));
  const isReadOnly = (text: string) => /^permissions:\n {2}contents: read\n(?! )/m.test(text);
  for (const name of readdirSync(path.join(root, '.github/workflows'))) {
    const text = read(`.github/workflows/${name}`);
    assert.deepEqual(unpinned(text), [], name); assert.ok(isReadOnly(text), name); assert.match(text, /timeout-minutes/, name);
  }
  assert.deepEqual(unpinned('      - uses: actions/checkout@v7\n        uses: x/y@main\n').length, 2);
  assert.ok(!isReadOnly('permissions:\n  contents: write\n') && !isReadOnly('permissions:\n  contents: read\n  packages: write\n'));
});

// GitHub waits for a check of exactly this name, so a renamed job would block every pull request for good.
test('the rules of main ask only for checks that exist and run for every pull request', () => {
  const names = readdirSync(path.join(root, '.github/workflows')).flatMap(file => {
    const text = read(`.github/workflows/${file}`), list = (key: string) => (new RegExp(`^ {8}${key}: \\[(.*)\\]$`, 'm').exec(text)?.[1] ?? '').split(',').map(item => item.trim().replaceAll("'", ''));
    if (!/^ {2}pull_request:$/m.test(text)) return [];
    return [...text.matchAll(/^ {4}name: (.*)$/gm)].flatMap(([, name]) => name.includes('matrix.os') ? list('os').flatMap(os => list('node').map(node => name.replace('${{ matrix.os }}', os).replace('${{ matrix.node }}', node))) : [name]);
  });
  const { rules } = JSON.parse(read('.github/rulesets/main.json')), wanted = rules.find(({ type }) => type === 'required_status_checks').parameters.required_status_checks.map(({ context }) => context);
  assert.ok(wanted.length > 5); assert.deepEqual(wanted.filter((name: string) => !names.includes(name)), []);
  assert.ok(names.includes('macos-latest, Node.js 26'), 'the canary: the names are really read from the files');
});
