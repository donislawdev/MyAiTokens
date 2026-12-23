// Line diff for the approval cards. Plain ES module with no browser APIs, so the tests can import it.
//
// The shared beginning and end of the file are trimmed first, because an edit is usually small and local. In the remaining middle the
// shortest list of changes is looked for (Myers, "An O(ND) Difference Algorithm"). Its cost grows with the number of changes, not with the
// size of the file, so two small edits far apart in a file of 20,000 lines are shown as two small edits.

export interface DiffLine { type: ' ' | '-' | '+'; text: string; oldNo?: number; newNo?: number }
export interface DiffHunk { skippedBefore: number; lines: DiffLine[] }
export interface Diff { hunks: DiffHunk[]; added: number; removed: number; skippedAfter: number }

// With more changed lines than this the whole middle is shown as removed and added, instead of freezing the page.
const maxChanges = 2500;
const lineOf = (type: DiffLine['type']) => (text: string): DiffLine => ({ type, text });
const same = lineOf(' '), gone = lineOf('-'), fresh = lineOf('+');
const split = (text: string): string[] => {
  if (!text) return [];
  const lines = text.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line);
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

function middle(a: string[], b: string[]): DiffLine[] {
  const n = a.length, m = b.length, most = Math.min(n + m, maxChanges);
  if (!n) return b.map(fresh);
  if (!m) return a.map(gone);
  // reach[k] is how far into `a` one can get on the diagonal k (position in a - position in b) with the changes made so far.
  const reach = new Int32Array(2 * most + 3), zero = most + 1, history: Int32Array[] = [];
  const down = (row: Int32Array, center: number, k: number, changes: number) => k === -changes || (k !== changes && row[center + k - 1] < row[center + k + 1]);
  let changes = 0;
  search: for (; ; changes++) {
    if (changes > most) return [...a.map(gone), ...b.map(fresh)];
    history.push(reach.slice(zero - changes - 1, zero + changes + 2));
    for (let k = -changes; k <= changes; k += 2) {
      let x = down(reach, zero, k, changes) ? reach[zero + k + 1] : reach[zero + k - 1] + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      reach[zero + k] = x;
      if (x >= n && x - k >= m) break search;
    }
  }
  // The way back, from the end to the beginning.
  const out: DiffLine[] = [];
  let x = n, y = m;
  for (; changes > 0; changes--) {
    const row = history[changes], center = changes + 1, k = x - y, before = k + (down(row, center, k, changes) ? 1 : -1), from = row[center + before];
    while (x > from && y > from - before) { out.push(same(a[--x])); y--; }
    if (x === from) out.push(fresh(b[--y])); else out.push(gone(a[--x]));
  }
  while (x > 0) out.push(same(a[--x]));
  return removedFirst(out.reverse());
}
// Within one block of changes, what was removed stands above what was added.
function removedFirst(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = [];
  let added: DiffLine[] = [];
  for (const line of lines) {
    if (line.type === '+') { added.push(line); continue; }
    if (line.type === ' ') { out.push(...added); added = []; }
    out.push(line);
  }
  return [...out, ...added];
}

// `before` is null for a new file, and `after` is null for a deleted one. `left` says how many unchanged lines of a large file were left
// out before and after these texts.
export function diffLines(before: string | null | undefined, after: string | null | undefined, context = 3, left = { start: 0, end: 0 }): Diff {
  const a = split(before ?? ''), b = split(after ?? '');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ops = [
    ...a.slice(0, start).map(same),
    ...middle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same)
  ];
  let oldNo = left.start, newNo = left.start, added = 0, removed = 0;
  const changed: number[] = [];
  ops.forEach((op, index) => {
    if (op.type !== '+') op.oldNo = ++oldNo;
    if (op.type !== '-') op.newNo = ++newNo;
    if (op.type === '+') added++;
    if (op.type === '-') removed++;
    if (op.type !== ' ') changed.push(index);
  });
  const hunks: DiffHunk[] = [];
  let previousEnd = -1;
  for (let k = 0; k < changed.length;) {
    let last = changed[k];
    let next = k + 1;
    while (next < changed.length && changed[next] - last <= context * 2 + 1) last = changed[next++];
    const from = Math.max(0, changed[k] - context), to = Math.min(ops.length - 1, last + context);
    hunks.push({ skippedBefore: from - (previousEnd + 1) + (hunks.length ? 0 : left.start), lines: ops.slice(from, to + 1) });
    previousEnd = to; k = next;
  }
  return { hunks, added, removed, skippedAfter: ops.length - 1 - previousEnd + left.end + (hunks.length ? 0 : left.start) };
}
