// What the checks on GitHub decide by themselves.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { decide as decideOsv, lockFiles, unread, type Report as OsvReport } from '../.github/scripts/osv-gate.ts';
import { isNewer, missedUpdates, newestWithin, oldPrices, pinned, wix } from '../.github/scripts/outdated.ts';
import { decide, type Report } from '../.github/scripts/semgrep-gate.ts';

const root = path.join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

test('a scan stops a change for what is serious, for what nobody knows yet, and for a rule that did not run', () => {
  const report = (severity: string | undefined, more: Report = {}): Report => ({
    results: [{ check_id: 'x', path: 'a.ts', start: { line: 3 }, extra: { severity, message: 'Bad\n  thing' } }],
    paths: { scanned: ['a.ts'] },
    ...more
  });
  for (const severity of ['ERROR', 'high', 'CRITICAL', 'SOMETHING NEW', undefined]) {
    assert.equal(decide(report(severity)).stops.length, 1, severity);
  }
  for (const severity of ['WARNING', 'info', 'MEDIUM']) {
    assert.deepEqual([decide(report(severity)).stops.length, decide(report(severity)).notes.length], [0, 1], severity);
  }
  assert.match(decide(report('ERROR')).stops[0], /^a\.ts:3 \[ERROR\] x: Bad thing$/);
  assert.equal(decide(report('INFO', { errors: [{ level: 'warn', type: 'Timeout' }] })).stops.length, 0);
  assert.match(decide(report('INFO', { errors: [{ level: 'error', type: 'Syntax' }] })).stops[0], /could not run: Syntax/);
  // Nothing found because nothing was read.
  for (const empty of [{}, { results: [] }, { results: [], paths: {} }, { results: [], paths: { scanned: [] } }]) {
    assert.throws(() => decide(empty), /read no file/);
  }
});

test('a known vulnerability stops the change that brings it, and only that one', () => {
  const report = (name: string, ids: string[], version = '1.0.0'): OsvReport => ({
    results: [
      {
        source: { path: '/src/package-lock.json' },
        packages: [
          {
            package: { name, version, ecosystem: 'npm' },
            vulnerabilities: ids.map(id => ({ id, aliases: [`CVE-${id}`], summary: 'Bad\n  thing' }))
          }
        ]
      }
    ]
  });
  assert.deepEqual(decideOsv(report('a', ['1'])), { stops: ['npm a 1.0.0 in /src/package-lock.json: 1: Bad thing'], notes: [] });
  const counts = (now: OsvReport, main: OsvReport) => {
    const { stops, notes } = decideOsv(now, main);
    return [stops.length, notes.length];
  };
  assert.deepEqual(counts(report('a', ['1'], '2.0.0'), report('a', ['1'])), [0, 1]); // A newer version that is still vulnerable.
  assert.deepEqual(counts(report('a', ['1', '2']), report('a', ['1'])), [1, 1]);
  assert.deepEqual(counts(report('a', ['CVE-1']), report('a', ['1'])), [0, 1]); // The same one under its other name.
  assert.deepEqual(counts(report('b', ['1']), report('a', ['1'])), [1, 0]);
  assert.deepEqual(decideOsv({ results: [] }), { stops: [], notes: [] });
  for (const broken of [{}, { results: null }] as OsvReport[]) assert.throws(() => decideOsv(broken), /not a report/);
  // A lock file that nobody read is not the same as one without vulnerabilities.
  assert.deepEqual(unread(report('a', [])), ['scripts/lint/requirements.txt']);
  assert.deepEqual(unread({ results: [{ source: { path: 'package-lock.json' }, packages: [] }] }), lockFiles);
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
  assert.deepEqual(
    tracked.filter(file => /(^|\/)([\w-]+[-.]lock(\.\w+)?|requirements[\w-]*\.txt|go\.sum|npm-shrinkwrap\.json)$/.test(file)).sort(),
    [...lockFiles].sort()
  );
});

test('every scanner is an image that nobody can replace, and Dependabot watches it', () => {
  const folder = 'scripts/scanners';
  const workflows = readdirSync(path.join(root, '.github/workflows'))
    .map(name => read(`.github/workflows/${name}`))
    .join('\n');
  const names = readdirSync(path.join(root, folder));
  assert.ok(names.length > 2);
  for (const name of names) {
    assert.match(read(`${folder}/${name}/Dockerfile`), /^(?:#.*\n)+FROM [\w./-]+:v?[\d.]+@sha256:[0-9a-f]{64}\n$/, name);
    assert.ok(workflows.includes(`$(sed -n 's/^FROM //p' ${folder}/${name}/Dockerfile)`), name);
  }
  const watched = read('.github/dependabot.yml');
  assert.ok(watched.includes(`directories: ["/${folder}/*"]`));
  // GitHub refuses its pull requests there, and the only sign of it is a failed run that nobody looks at.
  assert.ok(!/director(y|ies):.*\.github/.test(watched));
});

test('what becomes old without a change here is found: Node.js of the packages, WiX, and the prices', () => {
  const release = (version: string, security = false) => ({ version, date: '2026-12-01', security });
  const all = [release('v27.0.0', true), release('v26.16.0'), release('v26.15.10', true), release('v26.15.2'), release('v26.9.0', true)];
  assert.deepEqual(missedUpdates('26.15.2', all), { security: ['v26.15.10 of 2026-12-01'], other: ['v26.16.0 of 2026-12-01'] });
  assert.deepEqual(missedUpdates('26.16.0', all), { security: [], other: [] });
  assert.throws(() => missedUpdates('26.15.3', all), /does not list/);
  assert.deepEqual([isNewer('v1.10.0', '1.9.9'), isNewer('1.9.9', 'v1.10.0'), isNewer('2.0', '2.0')], [true, false, false]);
  assert.equal(pinned(wix.pattern, wix.files.map(read)).split('.')[0], String(wix.major));
  for (const texts of [[''], ['wix --version 5.0.2', ''], ['wix --version 5.0.2', "wixVersion = '5.0.3'"]]) {
    assert.throws(() => pinned(wix.pattern, texts), /the same version/);
  }
  const now = Date.parse('2026-12-23');
  const wixRelease = (tag: string, date = '2026-01-01', prerelease = false) => ({ tag_name: tag, published_at: date, prerelease });
  assert.equal(
    newestWithin(
      5,
      [
        wixRelease('v7.0.1'),
        wixRelease('v5.0.2'),
        wixRelease('v5.0.10'),
        wixRelease('v5.0.11', '2026-12-20'),
        wixRelease('v5.1.0', '2026-01-01', true)
      ],
      now
    ),
    'v5.0.10'
  );
  assert.throws(() => newestWithin(5, [wixRelease('v7.0.1')], now), /No release/);
  const price = (checked: string) => ({ company: 'x', checked, pricingPage: 'https://prices.example' });
  assert.equal(oldPrices(now, [price('2026-12-01'), price('2026-10-01'), price('not a day')]).length, 2);
  assert.deepEqual(oldPrices(Date.parse('2026-12-23')), []);
});

test('every action is pinned to a commit, and no workflow may write unless a job says so', () => {
  const unpinned = (text: string) =>
    [...text.matchAll(/^\s*(?:- )?uses: (.*)$/gm)]
      .map(([, action]) => action)
      .filter(action => !/^[\w./-]+@[0-9a-f]{40} # v[\d.]+$/.test(action));
  const isReadOnly = (text: string) => /^permissions:\n {2}contents: read\n(?! )/m.test(text);
  for (const name of readdirSync(path.join(root, '.github/workflows'))) {
    const text = read(`.github/workflows/${name}`);
    assert.deepEqual(unpinned(text), [], name);
    assert.ok(isReadOnly(text), name);
    assert.match(text, /timeout-minutes/, name);
  }
  assert.deepEqual(unpinned('      - uses: actions/checkout@v7\n        uses: x/y@main\n').length, 2);
  assert.ok(!isReadOnly('permissions:\n  contents: write\n') && !isReadOnly('permissions:\n  contents: read\n  packages: write\n'));
});

// GitHub waits for a check of exactly this name, so a renamed job would block every pull request for good.
test('the rules of main ask only for checks that exist and run for every pull request', () => {
  const names = readdirSync(path.join(root, '.github/workflows')).flatMap(file => {
    const text = read(`.github/workflows/${file}`);
    const list = (key: string) =>
      (new RegExp(`^ {8}${key}: \\[(.*)\\]$`, 'm').exec(text)?.[1] ?? '').split(',').map(item => item.trim().replaceAll("'", ''));
    if (!/^ {2}pull_request:$/m.test(text)) return [];
    return [...text.matchAll(/^ {4}name: (.*)$/gm)].flatMap(([, name]) =>
      name.includes('matrix.os')
        ? list('os').flatMap(os => list('node').map(node => name.replace('${{ matrix.os }}', os).replace('${{ matrix.node }}', node)))
        : [name]
    );
  });
  const { rules } = JSON.parse(read('.github/rulesets/main.json'));
  const wanted = rules
    .find(({ type }) => type === 'required_status_checks')
    .parameters.required_status_checks.map(({ context }) => context);
  assert.ok(wanted.length > 5);
  assert.deepEqual(
    wanted.filter((name: string) => !names.includes(name)),
    []
  );
  assert.ok(names.includes('windows-latest, Node.js 26'), 'the canary: the names are really read from the files');
});
