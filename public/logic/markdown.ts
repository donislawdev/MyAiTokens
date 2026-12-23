// A small Markdown parser with no browser APIs, so the tests can import it.
//
// It returns plain data. app.ts turns that data into DOM nodes, which means model text is never parsed as HTML:
// anything that is not one of the node types below stays literal text.
//
// Supported: fenced code, headings, paragraphs, bullet and numbered lists (one level of nesting per indent),
// block quotes, horizontal rules, pipe tables, and inline code, bold, italic, strikethrough, and http(s) links.

export type Inline = { type: 'text' | 'code' | 'strong' | 'em' | 'del'; text: string } | { type: 'link'; text: string; href: string };
interface ListItem {
  lines: Inline[][];
  blocks: Block[];
}
interface ListBlock {
  type: 'list';
  ordered: boolean;
  start: number;
  items: ListItem[];
}
type Align = 'left' | 'center' | 'right' | '';
export type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph'; lines: Inline[][] }
  | { type: 'rule' }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | ListBlock;

const MAX_DEPTH = 3;
// Lines are tested without the spaces at their end (see tidy), so no pattern has to look for those. A pattern that did would try every
// length of a long run of spaces, and one hostile line would freeze the page. For the same reason a dot stands for every character (s): some
// letters end a line for a pattern, but not for us.
const headingPattern = /^\s{0,3}(#{1,6})\s+(.+)$/s;
const rulePattern = /^\s{0,3}([-*_])(?:\s*\1){2,}$/;
const quotePattern = /^\s{0,3}>/;
const bulletPattern = /^(\s*)[-*+](?:\s+(.*))?$/s;
const orderedPattern = /^(\s*)(\d{1,9})[.)]\s+(.*)$/s;
const separatorPattern = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
// Three or more backticks or tildes on a line of their own. Backticks followed by more backticks are code inside a sentence.
const fencePattern = /^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/s;
// Alternatives in order: code, bold, strikethrough, link, italic with * (no space just inside), italic with _ (whole words only).
const inlinePattern =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\[[^\]\n]{1,300}\]\([^)\s]{1,2000}\))|(\*(?=[^*\s])[^*\n]*[^*\s]\*)|((?<![A-Za-z0-9_])_(?=[^_\s])[^_\n]*[^_\s]_(?![A-Za-z0-9_]))/g;

// Links must be plain http or https. javascript:, data:, and the rest stay as text.
export function safeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    if (match.index > last) out.push({ type: 'text', text: text.slice(last, match.index) });
    const token = match[0];
    if (match[1]) out.push({ type: 'code', text: token.slice(1, -1) });
    else if (match[2]) out.push({ type: 'strong', text: token.slice(2, -2) });
    else if (match[3]) out.push({ type: 'del', text: token.slice(2, -2) });
    else if (match[4]) {
      const split = token.indexOf('](');
      const href = safeUrl(token.slice(split + 2, -1));
      out.push(href ? { type: 'link', text: token.slice(1, split), href } : { type: 'text', text: token });
    } else out.push({ type: 'em', text: token.slice(1, -1) });
    last = match.index + token.length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

const TAB = 4;
const tidy = (line: string) => line.replace(/^[ \t]+/, space => space.replaceAll('\t', ' '.repeat(TAB))).trimEnd();
const indentOf = (line: string) => line.search(/[^ ]|$/);
// Takes up to `columns` of spaces and tabs off the start of a line, and leaves the rest of the line exactly as it is.
function unindent(line: string, columns: number): string {
  let index = 0;
  while (columns > 0 && (line[index] === ' ' || line[index] === '\t')) columns -= line[index++] === '\t' ? TAB : 1;
  return ' '.repeat(Math.max(0, -columns)) + line.slice(index);
}
interface Fence {
  indent: number;
  mark: string;
  lang: string;
}
function fenceStart(line: string): Fence | null {
  const match = fencePattern.exec(line);
  return match ? { indent: indentOf(line), mark: match[1] ?? match[3], lang: (match[2] ?? match[4]).trim() } : null;
}
// The line where the code ends: the same mark again, at least as long, and nothing else. A fence that is still open runs to the last line.
function fenceEnd(lines: string[], from: number, { mark }: Fence): number {
  let index = from + 1;
  while (index < lines.length) {
    const line = lines[index].trim();
    if (line.length >= mark.length && line === mark[0].repeat(line.length)) break;
    index++;
  }
  return index;
}
const paragraph = (lines: string[]): Block => ({ type: 'paragraph', lines: lines.map(line => parseInline(line.trim())) });
const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map(cell => cell.trim().replaceAll(String.raw`\|`, '|'));

interface ListStart {
  ordered: boolean;
  indent: number;
  start?: number;
  text: string;
}
function listStart(line: string): ListStart | null {
  if (rulePattern.test(line)) return null;
  let match = bulletPattern.exec(line);
  if (match) return { ordered: false, indent: match[1].length, text: match[2] ?? '' };
  match = orderedPattern.exec(line);
  return match ? { ordered: true, indent: match[1].length, start: Number(match[2]), text: match[3] } : null;
}

function isTableStart(lines: string[], index: number): boolean {
  if (
    index + 1 >= lines.length ||
    !lines[index].includes('|') ||
    !lines[index + 1].includes('|') ||
    !separatorPattern.test(lines[index + 1].trim())
  ) {
    return false;
  }
  const columns = splitRow(lines[index]).length;
  return columns <= 50 && columns === splitRow(lines[index + 1]).length;
}

// Whether a line ends the paragraph above it. A bullet or "1." starts a list even without a blank line, as models often write.
function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  if (headingPattern.test(line) || rulePattern.test(line) || quotePattern.test(line) || fenceStart(line) || isTableStart(lines, index)) {
    return true;
  }
  const item = listStart(line);
  return !!item?.text && (!item.ordered || item.start === 1);
}

// The next line that is not blank.
function pastBlank(lines: string[], from: number): number {
  let index = from;
  while (index < lines.length && !lines[index].trim()) index++;
  return index;
}
// The line after this one. Code is taken whole: its own lines may start further left than the list that it is in.
function pastCode(lines: string[], index: number): number {
  const fence = fenceStart(lines[index]);
  return Math.min(lines.length, (fence ? fenceEnd(lines, index, fence) : index) + 1);
}
// What belongs to one item of a list: the other lines of its text, everything more indented below it, and the line after it.
function itemLines(raw: string[], lines: string[], from: number, inner: number): { own: string[]; nested: string[]; next: number } {
  const own: string[] = [];
  const nested: string[] = [];
  let index = from;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      // A blank line stays inside the item only when more indented content follows it.
      const next = pastBlank(lines, index);
      if (next === lines.length || indentOf(lines[next]) < inner) break;
      nested.push('');
      index = next;
    } else if (indentOf(line) >= inner) {
      const next = pastCode(lines, index);
      for (const text of raw.slice(index, next)) nested.push(unindent(text, inner));
      index = next;
    } else if (listStart(line) || startsBlock(lines, index)) break;
    else {
      own.push(line.trim());
      index++;
    }
  }
  return { own, nested, next: index };
}
// `first` is the marker found on line `from`. `raw` holds the same lines as they were written, for the code in them.
function parseList({ raw, lines, index: from, depth }: Place, first: ListStart): [ListBlock, number] {
  const list: ListBlock = { type: 'list', ordered: first.ordered, start: first.start ?? 1, items: [] };
  const belongs = (start: ListStart | null): start is ListStart =>
    !!start && start.ordered === first.ordered && Math.abs(start.indent - first.indent) <= 1;
  let index = from;
  while (index < lines.length && list.items.length < 500) {
    const start = listStart(lines[index]);
    if (!belongs(start)) break;
    const { own, nested, next } = itemLines(raw, lines, index + 1, first.indent + 2);
    list.items.push({ lines: [start.text, ...own].map(text => parseInline(text)), blocks: nested.length ? deeper(nested, depth) : [] });
    // A blank line between two items does not end the list.
    const after = pastBlank(lines, next);
    index = after < lines.length && belongs(listStart(lines[after])) ? after : next;
  }
  return [list, index];
}
// What stands inside a quote or an item. Nested very deeply, it becomes plain text instead of recursing without limit.
const deeper = (lines: string[], depth: number): Block[] =>
  depth < MAX_DEPTH ? parseSegment(lines.join('\n'), depth + 1) : [paragraph(lines.filter(Boolean))];

// Each of these reads one kind of block at a line, and says which line comes after it. Null: something else starts there.
interface Place {
  raw: string[];
  lines: string[];
  index: number;
  depth: number;
}
type Reader = (place: Place) => [Block, number] | null;
const readCode: Reader = ({ raw, lines, index }) => {
  const fence = fenceStart(lines[index]);
  if (!fence) return null;
  const end = fenceEnd(lines, index, fence);
  const code = raw
    .slice(index + 1, end)
    .map(item => unindent(item, fence.indent))
    .join('\n');
  return [{ type: 'code', lang: fence.lang, code: end < lines.length && end > index + 1 ? `${code}\n` : code }, end + 1];
};
const readHeading: Reader = ({ lines, index }) => {
  const heading = headingPattern.exec(lines[index]);
  return heading && [{ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) }, index + 1];
};
const readRule: Reader = ({ lines, index }) => (rulePattern.test(lines[index]) ? [{ type: 'rule' }, index + 1] : null);
const readQuote: Reader = ({ raw, lines, index, depth }) => {
  let end = index;
  while (end < lines.length && quotePattern.test(lines[end])) end++;
  return end === index
    ? null
    : [
        {
          type: 'quote',
          blocks: deeper(
            raw.slice(index, end).map(line => line.replace(/^\s{0,3}>\s?/, '')),
            depth
          )
        },
        end
      ];
};
function alignment(cell: string): Align {
  if (cell.endsWith(':')) return cell.startsWith(':') ? 'center' : 'right';
  return cell.startsWith(':') ? 'left' : '';
}
const readTable: Reader = ({ lines, index }) => {
  if (!isTableStart(lines, index)) return null;
  const header = splitRow(lines[index]);
  const align = splitRow(lines[index + 1]).map(alignment);
  const rows: Inline[][][] = [];
  let next = index + 2;
  while (next < lines.length && lines[next].trim() && lines[next].includes('|') && rows.length < 500) {
    const cells = splitRow(lines[next++]);
    // A row with more cells than the header keeps them all, in its last column.
    rows.push(header.map((_, column) => parseInline(column < header.length - 1 ? (cells[column] ?? '') : cells.slice(column).join(' | '))));
  }
  return [{ type: 'table', align, header: header.map(cell => parseInline(cell)), rows }, next];
};
const readList: Reader = place => {
  const marker = listStart(place.lines[place.index]);
  return marker && parseList(place, marker);
};
function readParagraph({ lines, index }: Place): [Block, number] {
  let end = index + 1;
  while (end < lines.length && lines[end].trim() && !startsBlock(lines, end)) end++;
  return [paragraph(lines.slice(index, end)), end];
}
function parseSegment(text: string, depth: number): Block[] {
  const raw = text.split('\n');
  const lines = raw.map(tidy);
  const blocks: Block[] = [];
  let index = pastBlank(lines, 0);
  while (index < lines.length) {
    const place = { raw, lines, index, depth };
    const [block, next] =
      readCode(place) ??
      readHeading(place) ??
      readRule(place) ??
      readQuote(place) ??
      readTable(place) ??
      readList(place) ??
      readParagraph(place);
    blocks.push(block);
    index = pastBlank(lines, next);
  }
  return blocks;
}

// An unterminated code fence counts as code, so a streaming answer looks right while it is still arriving.
export function parseMarkdown(text: string, depth = 0): Block[] {
  return parseSegment(text.replace(/\r\n?/g, '\n'), depth);
}
