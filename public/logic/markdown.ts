// A small Markdown parser with no browser APIs, so the tests can import it.
//
// It returns plain data. app.ts turns that data into DOM nodes, which means model text is never parsed as HTML:
// anything that is not one of the node types below stays literal text.
//
// Supported: fenced code, headings, paragraphs, bullet and numbered lists (one level of nesting per indent),
// block quotes, horizontal rules, pipe tables, and inline code, bold, italic, strikethrough, and http(s) links.

export type Inline = { type: 'text' | 'code' | 'strong' | 'em' | 'del'; text: string } | { type: 'link'; text: string; href: string };
export interface ListItem { lines: Inline[][]; blocks: Block[] }
export interface ListBlock { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
export type Align = 'left' | 'center' | 'right' | '';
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
// length of a long run of spaces, and one hostile line would freeze the page.
const headingPattern = /^\s{0,3}(#{1,6})\s+(.+)$/;
const rulePattern = /^\s{0,3}([-*_])(?:\s*\1){2,}$/;
const quotePattern = /^\s{0,3}>/;
const bulletPattern = /^(\s*)[-*+](?:\s+(.*))?$/;
const orderedPattern = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const separatorPattern = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
// Three or more backticks or tildes on a line of their own. Backticks followed by more backticks are code inside a sentence.
const fencePattern = /^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
// Alternatives in order: code, bold, strikethrough, link, italic with * (no space just inside), italic with _ (whole words only).
const inlinePattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\[[^\]\n]{1,300}\]\([^)\s]{1,2000}\))|(\*(?=[^*\s])[^*\n]*[^*\s]\*)|((?<![A-Za-z0-9_])_(?=[^_\s])[^_\n]*[^_\s]_(?![A-Za-z0-9_]))/g;

// Links must be plain http or https. javascript:, data:, and the rest stay as text.
export function safeUrl(value: string): string | null {
  try { const url = new URL(value); return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null; } catch { return null; }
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
const tidy = (line: string) => line.replace(/^[ \t]+/, space => space.replace(/\t/g, ' '.repeat(TAB))).trimEnd();
const indentOf = (line: string) => line.search(/[^ ]|$/);
// Takes up to `columns` of spaces and tabs off the start of a line, and leaves the rest of the line exactly as it is.
function unindent(line: string, columns: number): string {
  let index = 0;
  while (columns > 0 && (line[index] === ' ' || line[index] === '\t')) columns -= line[index++] === '\t' ? TAB : 1;
  return ' '.repeat(Math.max(0, -columns)) + line.slice(index);
}
interface Fence { indent: number; mark: string; lang: string }
function fenceStart(line: string): Fence | null {
  const match = line.match(fencePattern);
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
const splitRow = (line: string) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));

interface ListStart { ordered: boolean; indent: number; start?: number; text: string }
function listStart(line: string): ListStart | null {
  if (rulePattern.test(line)) return null;
  let match = line.match(bulletPattern);
  if (match) return { ordered: false, indent: match[1].length, text: match[2] ?? '' };
  match = line.match(orderedPattern);
  return match ? { ordered: true, indent: match[1].length, start: Number(match[2]), text: match[3] } : null;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length || !lines[index].includes('|') || !lines[index + 1].includes('|') || !separatorPattern.test(lines[index + 1].trim())) return false;
  const columns = splitRow(lines[index]).length;
  return columns <= 50 && columns === splitRow(lines[index + 1]).length;
}

// Whether a line ends the paragraph above it. A bullet or "1." starts a list even without a blank line, as models often write.
function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  if (headingPattern.test(line) || rulePattern.test(line) || quotePattern.test(line) || fenceStart(line) || isTableStart(lines, index)) return true;
  const item = listStart(line);
  return !!item?.text && (!item.ordered || item.start === 1);
}

// `first` is the marker found on line `from`. `raw` holds the same lines as they were written, for the code in them.
function parseList(raw: string[], lines: string[], from: number, first: ListStart, depth: number): [ListBlock, number] {
  const list: ListBlock = { type: 'list', ordered: first.ordered, start: first.start ?? 1, items: [] };
  let index = from;
  const inner = first.indent + 2;
  while (index < lines.length && list.items.length < 500) {
    const start = listStart(lines[index]);
    if (!start || start.ordered !== first.ordered || start.indent < first.indent - 1 || start.indent > first.indent + 1) break;
    const item: ListItem = { lines: [parseInline(start.text)], blocks: [] };
    const nested: string[] = [];
    index++;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        // A blank line stays inside the item only when more indented content follows it.
        let next = index;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next < lines.length && indentOf(lines[next]) >= inner) { nested.push(''); index = next; continue; }
        break;
      }
      if (indentOf(line) >= inner) {
        // Code is taken whole: its own lines may start further left than the list.
        const fence = fenceStart(line), end = fence ? fenceEnd(lines, index, fence) : index;
        while (index <= end && index < lines.length) nested.push(unindent(raw[index++], inner));
        continue;
      }
      if (listStart(line) || startsBlock(lines, index)) break;
      item.lines.push(parseInline(line.trim())); index++;
    }
    if (nested.length) item.blocks = depth < MAX_DEPTH ? parseSegment(nested.join('\n'), depth + 1) : [paragraph(nested.filter(Boolean))];
    list.items.push(item);
    // A blank line between two items does not end the list.
    let next = index;
    while (next < lines.length && !lines[next].trim()) next++;
    if (next > index) {
      const peek = next < lines.length ? listStart(lines[next]) : null;
      if (peek && peek.ordered === first.ordered && Math.abs(peek.indent - first.indent) <= 1) index = next;
    }
  }
  return [list, index];
}

function parseSegment(text: string, depth: number): Block[] {
  const raw = text.split('\n'), lines = raw.map(tidy);
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = fenceStart(line);
    if (fence) {
      const end = fenceEnd(lines, index, fence), code = raw.slice(index + 1, end).map(item => unindent(item, fence.indent)).join('\n');
      blocks.push({ type: 'code', lang: fence.lang, code: end < lines.length && end > index + 1 ? `${code}\n` : code });
      index = end + 1;
      continue;
    }
    const heading = line.match(headingPattern);
    if (heading) { blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) }); index++; continue; }
    if (rulePattern.test(line)) { blocks.push({ type: 'rule' }); index++; continue; }
    if (quotePattern.test(line)) {
      const inner: string[] = [];
      while (index < lines.length && quotePattern.test(lines[index])) inner.push(raw[index++].replace(/^\s{0,3}>\s?/, ''));
      // Deeply nested quotes become plain text instead of recursing without limit.
      blocks.push({ type: 'quote', blocks: depth < MAX_DEPTH ? parseSegment(inner.join('\n'), depth + 1) : [paragraph(inner)] });
      continue;
    }
    if (isTableStart(lines, index)) {
      const header = splitRow(lines[index]);
      const align = splitRow(lines[index + 1]).map((cell): Align => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : '');
      index += 2;
      const rows: Inline[][][] = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes('|') && rows.length < 500) {
        const cells = splitRow(lines[index++]);
        // A row with more cells than the header keeps them all, in its last column.
        rows.push(header.map((_, column) => parseInline(column < header.length - 1 ? cells[column] ?? '' : cells.slice(column).join(' | '))));
      }
      blocks.push({ type: 'table', align, header: header.map(cell => parseInline(cell)), rows });
      continue;
    }
    const marker = listStart(line);
    if (marker) { const [list, next] = parseList(raw, lines, index, marker, depth); blocks.push(list); index = next; continue; }
    const lined: string[] = [];
    while (index < lines.length && lines[index].trim() && !(lined.length && startsBlock(lines, index))) lined.push(lines[index++]);
    blocks.push(paragraph(lined));
  }
  return blocks;
}

// An unterminated code fence counts as code, so a streaming answer looks right while it is still arriving.
export function parseMarkdown(text: string, depth = 0): Block[] {
  return parseSegment(text.replace(/\r\n?/g, '\n'), depth);
}
