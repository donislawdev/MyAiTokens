// The line diff shown on approval cards.
import assert from 'node:assert/strict';
import test from 'node:test';
import { diffLines } from '../public/logic/diff.ts';
import { aroundChange } from '../src/project/proposal.ts';
import { fuzz } from './support/random.ts';

test('diffs show only changed lines with context and line numbers', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const edited = [...lines];
  edited[9] = 'changed 10';
  const result = diffLines(`${lines.join('\n')}\n`, `${edited.join('\n')}\n`);
  assert.deepEqual([result.added, result.removed, result.hunks.length], [1, 1, 1]);
  const [hunk] = result.hunks;
  assert.equal(hunk.skippedBefore, 6);
  assert.equal(result.skippedAfter, 7);
  assert.deepEqual(
    hunk.lines.map(line => line.type),
    [' ', ' ', ' ', '-', '+', ' ', ' ', ' ']
  );
  assert.deepEqual([hunk.lines[3].oldNo, hunk.lines[4].newNo], [10, 10]);
  assert.equal(diffLines('a\nb\n', 'a\nb\n').hunks.length, 0);
  assert.equal(diffLines('a\r\nb\r\n', 'a\nb\n').hunks.length, 0);
  const created = diffLines(null, 'one\ntwo\n');
  assert.deepEqual([created.added, created.removed], [2, 0]);
  const apart = [...lines];
  apart[1] = 'x';
  apart[18] = 'y';
  const far = diffLines(lines.join('\n'), apart.join('\n'));
  assert.equal(far.hunks.length, 2);
  assert.ok(far.hunks[1].skippedBefore > 0);
  const large = diffLines(
    Array.from({ length: 2200 }, (_, index) => `a${index}`).join('\n'),
    Array.from({ length: 2200 }, (_, index) => `b${index}`).join('\n')
  );
  assert.deepEqual([large.added, large.removed], [2200, 2200]);
});

test('a diff always tells the whole change: taking its lines apart gives both files back', async () => {
  const check = (diff: typeof diffLines) =>
    fuzz(random => {
      const lines = () => Array.from({ length: random.between(0, 12) }, () => random.pick(['a', 'b', 'c', '', '  a']));
      const before = lines();
      const after = random.between(0, 1)
        ? lines()
        : before.toSpliced(random.between(0, before.length), random.between(0, 2), ...lines().slice(0, 2));
      const text = (list: string[]) => list.map(line => `${line}\n`).join('');
      const result = diff(text(before), text(after), 1000);
      const shown = result.hunks.flatMap(hunk => hunk.lines);
      const same = text(before) === text(after);
      if (same) {
        assert.equal(shown.length, 0);
        return;
      }
      assert.deepEqual(
        shown.filter(line => line.type !== '+').map(line => line.text),
        before
      );
      assert.deepEqual(
        shown.filter(line => line.type !== '-').map(line => line.text),
        after
      );
      assert.deepEqual(
        [result.added, result.removed],
        ['+', '-'].map(type => shown.filter(line => line.type === type).length)
      );
      // With less context, lines are skipped, but every number still points at the right line.
      for (const line of diff(text(before), text(after), 1).hunks.flatMap(hunk => hunk.lines)) {
        if (line.oldNo) assert.equal(before[line.oldNo - 1], line.text);
        if (line.newNo) assert.equal(after[line.newNo - 1], line.text);
      }
    }, 1000);
  await check(diffLines);
  await assert.rejects(
    check((before, after, context) => diffLines(before, `${after ?? ''}`.replace(/^a\n/, ''), context)),
    /Failed with FUZZ_SEED/
  );
});

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1} of the file`);
const joined = (lines: string[]) => `${lines.join('\n')}\n`;

test('small edits far apart in a very large file are shown as small edits, quickly', () => {
  const before = numbered(20000);
  const after = [...before];
  after[2] = 'changed at the beginning';
  after.splice(10000, 1, 'two lines', 'in the middle');
  after[19990] = 'changed at the end';
  const start = performance.now();
  const result = diffLines(joined(before), joined(after));
  assert.deepEqual([result.added, result.removed, result.hunks.length], [4, 3, 3]);
  assert.deepEqual(
    result.hunks[1].lines.map(line => line.type),
    [' ', ' ', ' ', '-', '+', '+', ' ', ' ', ' ']
  );
  assert.ok(performance.now() - start < 1000);
});

test('the fewest lines are shown as changed', () =>
  fuzz(random => {
    const lines = () => Array.from({ length: random.between(0, 9) }, () => random.pick(['a', 'b', 'c', 'd']));
    const a = lines();
    const b = lines();
    const common: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
      }
    }
    const { added, removed } = diffLines(a.length ? joined(a) : '', b.length ? joined(b) : '');
    assert.deepEqual([removed, added], [a.length - common[0][0], b.length - common[0][0]]);
  }, 1000));

test('the page gets only the changed part of a large file, and shows the same as for the whole file', () =>
  fuzz(random => {
    const before = numbered(random.between(1, 40));
    const after = [...before];
    const ending = random.pick(['\n', '\r\n']);
    const last = random.pick(['', ending]);
    for (let edits = random.between(1, 3); edits > 0; edits--) {
      after.splice(random.between(0, after.length), random.between(0, 2), ...random.pick([[], ['new'], ['new', '', 'lines']]));
    }
    const [old, fresh] = [before.join(ending) + last, after.join(ending) + random.pick([last, ''])];
    const part = aroundChange(old, fresh, 0);
    assert.ok(part);
    assert.ok(part.before !== null && part.after !== null && old.includes(part.before) && fresh.includes(part.after));
    assert.deepEqual(diffLines(part.before, part.after, 3, part.left), diffLines(old, fresh));
    assert.equal(aroundChange(old, fresh), null);
  }, 2000));
