// Reading a project from above: the functions and headings of a file, where one of them ends, and a compact tree of all files.
import { searchFiles } from './search.ts';
import type { Workspace } from './workspace.ts';
import { counted } from '../values.ts';

const maxParseBytes = 8e6; // These functions read a file whole.
// A longer line was made by a program, and one made to be slow would keep the patterns below busy for hours.
const maxLine = 1000;

const sqlKinds = ['table', 'view', 'function', 'procedure', 'proc', 'trigger', 'index', 'type', 'schema', 'sequence'].join('|');
const sqlExtras = ['temp', 'temporary', 'unique', 'materialized', 'unlogged', 'global', 'local'].join('|');
const sqlDefinition = new RegExp(String.raw`^\s*create\s+(or\s+(replace|alter)\s+)?((${sqlExtras})\s+)*(${sqlKinds})\b`, 'i');
// Lines that start a function, class, type, or heading, per kind of file. A simple pattern match, not a parser:
// cheap, and good enough to know where to read.
const outlinePatterns: [RegExp, RegExp[]][] = [
  [
    /\.(m?[jt]sx?|c[jt]s)$/i,
    [
      /^\s*(export\s+)?(default\s+)?(async\s+)?function\b/,
      /^\s*(export\s+)?(default\s+)?(abstract\s+)?class\s+[\w$]/,
      /^\s*(export\s+)?(declare\s+)?(interface|type|enum|namespace)\s+[\w$]/,
      /^\s*(export\s+)?(const|let|var)\s+[\w$]+\s*(:[^=]+)?=\s*(async\s+)?(function\b|\([^)]*\)\s*(:[^=]+)?=>|[\w$]+\s*=>)/,
      /^\s+((public|private|protected|static|async|get|set|readonly|override)\s+)*\*?#?[\w$]+\s*\([^)]*\)\s*(:[^{]+)?\{\s*$/
    ]
  ],
  [/\.pyi?$/i, [/^\s*(async\s+)?def\s+\w/, /^\s*class\s+\w/]],
  [/\.go$/i, [/^func\s/, /^type\s+\w/]],
  [/\.rs$/i, [/^\s*(pub(\([^)]*\))?\s+)?(async\s+)?(unsafe\s+)?(fn|struct|enum|trait|impl|mod|type)\b/]],
  [
    /\.(cs|java|kt|kts|swift|scala)$/i,
    [
      /^\s*(\[[^\]]*\]\s*)*((public|private|protected|internal|static|abstract|sealed|override|virtual|async|final|open|data|partial|readonly|suspend)\s+)*(class|interface|record|struct|enum|object|fun|func|protocol|extension)\s+\w/,
      /^\s*(public|private|protected|internal)\s+((static|abstract|override|virtual|async|final|synchronized)\s+)*[\w<>[\],.?]+\s+\w+\s*\(/
    ]
  ],
  [/\.(c|h|cc|cpp|cxx|hpp)$/i, [/^[A-Za-z_][\w\s*&:<>,]*\b\w+\s*\([^;]*$/, /^\s*(class|struct|enum|namespace)\s+\w/]],
  [/\.rb$/i, [/^\s*(def|class|module)\s/]],
  [/\.lua$/i, [/^\s*(local\s+)?function\s+[\w.:]+/, /^\s*(local\s+)?[\w.]+\s*=\s*function\b/]],
  [/\.(sh|bash|zsh)$/i, [/^\s*function\s+[\w:.-]+/, /^\s*[\w:.-]+\s*\(\)/]],
  [/\.psm?1$/i, [/^\s*(function|filter|class|enum|workflow|configuration)\s+[\w:-]+/i]],
  [/\.sql$/i, [sqlDefinition]],
  [/\.php$/i, [/^\s*((public|private|protected|static|abstract|final)\s+)*(function|class|interface|trait|enum)\s+\w/]],
  [/\.(md|markdown|mdx)$/i, [/^#{1,6}\s/]],
  [/\.(css|scss|sass|less)$/i, [/^[^\s@}/][^{]*\{/, /^@(media|supports|layer|keyframes|container|mixin)\b/]],
  [
    /\.(html?|vue|svelte)$/i,
    [/^\s*<(script|style|template|header|main|nav|section|footer|form|dialog)\b/, /^\s*(export\s+)?(async\s+)?function\s+\w/]
  ]
];
const notDeclarations = /^\s*(if|for|while|switch|catch|return|else|do|try|with|await|new|typeof|delete|throw|case|elif|except)\b/;
const markdownFile = /\.(md|markdown|mdx)$/i;
const notCode = /\.(md|markdown|mdx|css|scss|sass|less)$/i;
const sqlFile = /\.sql$/i;
// Languages where a declaration ends with the word `end`.
const wordEnded = /\.(rb|lua)$/i;
const maxRows = 400;
// Where a declaration that starts at line `start` (1-based) ends. Markdown: at the next heading of the same or a higher level.
// SQL: before the next one, because semicolons are also inside. Python: where the indentation returns. Ruby and Lua: at the `end` with the
// same indentation. Everything else: where its braces balance again.
function symbolEnd(name: string, lines: string[], start: number): number {
  if (markdownFile.test(name)) return sectionEnd(lines, start);
  if (sqlFile.test(name)) {
    const next = lines.findIndex((line, index) => index >= start && line.length <= maxLine && sqlDefinition.test(line));
    return lines.slice(0, next < 0 ? lines.length : next).findLastIndex(line => line.trim()) + 1;
  }
  if (wordEnded.test(name)) return wordEnd(lines, start);
  return /\.(pyi?)$/i.test(name) ? indentedEnd(lines, start) : bracesEnd(lines, start);
}
function wordEnd(lines: string[], start: number): number {
  const first = lines[start - 1];
  // On one line: `def name = value`, or with its `end`.
  if (/\bend\s*[,)]?$/.test(first.trimEnd()) || /^\s*def\s+[\w.?!]+(\([^)]*\))?\s*=\s/.test(first)) return start;
  const own = indentOf(first);
  const last = lines.findIndex((line, index) => index >= start && /^\s*end\b/.test(line) && indentOf(line) <= own);
  return last < 0 ? Math.min(lines.length, start + 200) : last + 1;
}
function sectionEnd(lines: string[], start: number): number {
  const level = (line: string) => /^#{1,6}(?=\s)/.exec(line)?.[0].length ?? Infinity;
  const own = level(lines[start - 1]);
  const next = lines.findIndex((line, index) => index >= start && level(line) <= own);
  return next < 0 ? lines.length : next;
}
const indentOf = (line: string) => (/^\s*/.exec(line)?.[0] ?? '').replaceAll('\t', '    ').length;
function indentedEnd(lines: string[], start: number): number {
  const own = indentOf(lines[start - 1]);
  let last = start;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    if (indentOf(line) <= own && !/^\s*[)\]}]/.test(line)) break;
    last = index + 1;
  }
  return last;
}
// Strings and comments are removed, roughly, so a brace inside them does not count.
const codeOf = (line: string) =>
  line.length > maxLine
    ? line
    : line
        .replace(/\\./g, '')
        .replace(/(['"`])(?:(?!\1).)*\1/g, '')
        .replace(/\/\/[^]*/, '')
        .replace(/\/\*.*?\*\//g, '');
function bracesEnd(lines: string[], start: number): number {
  let depth = 0;
  let opened = false;
  for (let index = start - 1; index < lines.length; index++) {
    const code = codeOf(lines[index]);
    for (const char of code) {
      if (char === '{') {
        depth++;
        opened = true;
      } else if (char === '}') depth--;
    }
    // A declaration without a body (`const x = () => y;`, a type alias) ends at its semicolon.
    if (opened ? depth <= 0 : code.trimEnd().endsWith(';')) return index + 1;
  }
  return Math.min(lines.length, start + 200);
}

// A compact tree of the project for the start of a conversation: folders with their file counts, and the files of small
// folders near the top. It saves the model the first few list_files calls. Bounded to about 1,500 tokens: a project that is too large for
// that is shown less deep, because knowing every upper folder helps more than knowing everything about the first one.
interface Folder {
  dirs: Map<string, Folder>;
  files: string[];
  total: number;
}
export function projectMap(files: string[], limit = 6000): { text: string; cut: boolean; total: number } {
  const empty = (): Folder => ({ dirs: new Map(), files: [], total: 0 });
  const root = empty();
  for (const file of files) {
    const parts = file.split('/');
    let node = root;
    node.total++;
    for (const part of parts.slice(0, -1)) {
      const next = node.dirs.get(part) ?? empty();
      node.dirs.set(part, next);
      node = next;
      node.total++;
    }
    node.files.push(parts.at(-1)!);
  }
  const kinds = (names: string[]) => {
    const counts = new Map<string, number>();
    for (const name of names) {
      const ext = /\.[^.]+$/.exec(name)?.[0] ?? '(none)';
      counts.set(ext, (counts.get(ext) || 0) + 1);
    }
    return [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([ext, count]) => `${ext} ×${count}`)
      .join(', ');
  };
  let out: string[] = [];
  let size = 0;
  let cut = false;
  const add = (line: string) => {
    if (size + line.length + 1 > limit) {
      cut = true;
      return false;
    }
    out.push(line);
    size += line.length + 1;
    return true;
  };
  const walk = (node: Folder, depth: number, deepest: number) => {
    const pad = '  '.repeat(depth);
    if (node.files.length <= (depth === 0 ? 25 : 10)) {
      for (const name of node.files) if (!add(`${pad}${name}`)) return;
    } else if (!add(`${pad}[${node.files.length} files: ${kinds(node.files)}]`)) return;
    for (const [name, child] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!add(`${pad}${name}/ (${counted(child.total, 'file')})`)) return;
      if (depth < deepest) walk(child, depth + 1, deepest);
    }
  };
  for (const deepest of [2, 1, 0]) {
    out = [];
    size = 0;
    cut = false;
    walk(root, 0, deepest);
    if (!cut) break;
  }
  return { text: out.join('\n'), cut, total: root.total };
}
const patternsFor = (name: string) => outlinePatterns.find(([match]) => match.test(name))?.[1];
// The numbers of the lines that declare something, or only those that name `word`, which is much quicker to look for first.
function declarations(name: string, lines: string[], { word, most = Infinity }: { word?: RegExp; most?: number } = {}): number[] {
  const patterns = patternsFor(name) ?? [];
  const markdown = markdownFile.test(name);
  const found: number[] = [];
  let fenced = false;
  for (let index = 0; index < lines.length && found.length < most; index++) {
    const line = lines[index];
    if (markdown && /^\s*(```|~~~)/.test(line)) fenced = !fenced; // Code blocks in Markdown are not headings.
    if (fenced || line.length > maxLine || !line.trim() || (word && !word.test(line)) || notDeclarations.test(line)) continue;
    if (patterns.some(pattern => pattern.test(line))) found.push(index + 1);
  }
  return found;
}
export function outlineText(name: string, text: string): { rows: string[]; total: number } | null {
  if (!patternsFor(name)) return null;
  const lines = text.split(/\r?\n/);
  const rows = declarations(name, lines, { most: maxRows }).map(line => `${line}\t${lines[line - 1].trimEnd().slice(0, 160)}`);
  return { rows, total: lines.length };
}

// One line per function, class, type, or heading, with line numbers, so a large file can be read in the right place.
export async function outlineFile(workspace: Workspace, relative: string): Promise<string> {
  const text = await workspace.read(relative, true, maxParseBytes);
  const result = outlineText(relative, text);
  const label = `${workspace.prefix}${relative}`;
  if (!result) {
    throw new Error(
      'Outlines are available for JavaScript, TypeScript, Python, Go, Rust, C#, Java, Kotlin, Swift, C and C++, Ruby, PHP, Lua, shell, PowerShell, SQL, Markdown, CSS, and HTML files. Use read_file with a line range instead.'
    );
  }
  if (!result.rows.length) {
    return `[${label} · ${result.total} lines · no functions, classes, or headings were recognized. Use read_file instead.]`;
  }
  const limited = result.rows.length < maxRows ? '' : `\n[Outline limited to ${maxRows} entries. read_symbol finds the others by name.]`;
  return `[${label} · outline · ${result.rows.length} entries in ${result.total} lines]\n${result.rows.join('\n')}${limited}`;
}

const named = (name: string, flags = '') => new RegExp(String.raw`(^|[^\w$])${RegExp.escape(name)}([^\w$]|$)`, flags);
function wantedName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.length > 200) throw new Error('Give the name of a function, class, or heading.');
  return name.trim();
}
// The text without the types in <…>, also where types stand inside types. A < without its > stays.
function withoutTypes(part: string): string {
  const opened: number[] = [];
  let kept = '';
  for (const sign of part) {
    const start = sign === '>' ? opened.pop() : undefined;
    if (sign === '<') opened.push(kept.length);
    kept = start === undefined ? kept + sign : kept.slice(0, start);
  }
  return kept;
}
// A declaration often mentions other names too: `function start(options: Options)` is not where Options is declared. So one where the name
// comes first, right after the words of the language, counts more than one that only mentions it.
const mentionsOnly = (line: string, name: string) => {
  const start = line
    .slice(0, line.search(named(name)) + 1)
    // What may stand in front of a name: attributes, `pub(crate)`, the receiver of a method in Go, a namespace, and the types in <…>.
    .replace(/^\s*(\[[^\]]*\]\s*)+/, '')
    .replace(/^\s*(pub|func)\s*\([^)]*\)/, '')
    .replaceAll('::', '');
  const before = start
    .split(/([()=])/)
    .map(withoutTypes)
    .join('');
  return /[(=:<]|\b(extends|implements|for|on)\b/i.test(before);
};

const maxCandidates = 3000;
const maxListed = 40;
// Where something is declared, looked for in the code of the whole project.
export async function findSymbol(workspace: Workspace, name: unknown): Promise<string> {
  const wanted = wantedName(name);
  const mentioned = await searchFiles(workspace, wanted, { mode: 'files', matchCase: true });
  const files = (mentioned.files ?? []).map(({ path }) => path).filter(path => patternsFor(path) && !notCode.test(path));
  const word = named(wanted);
  const declaredIn = async (path: string) => {
    const lines = (await workspace.read(path, false, maxParseBytes).catch(() => '')).split(/\r?\n/);
    return declarations(path, lines, { word })
      .filter(line => !mentionsOnly(lines[line - 1], wanted))
      .map(line => ({ path, line, text: lines[line - 1].trim().slice(0, 160) }));
  };
  const found: Awaited<ReturnType<typeof declaredIn>> = [];
  // A few at a time: a common name is in thousands of files.
  for (let at = 0; at < Math.min(files.length, maxCandidates); at += 20) {
    found.push(...(await Promise.all(files.slice(at, Math.min(at + 20, maxCandidates)).map(declaredIn))).flat());
  }
  const partial =
    files.length > maxCandidates || mentioned.truncated || mentioned.listCapped
      ? `\n[Only the first ${Math.min(files.length, maxCandidates).toLocaleString('en-US')} files that contain this name were checked. Find the others with search_files.]`
      : '';
  if (!found.length) {
    throw new Error(
      `No function, class, or type named "${wanted}" was recognized in the project. It may be a variable or come from a dependency: use search_files.${partial}`
    );
  }
  if (found.length === 1) return `${await readSymbol(workspace, found[0].path, wanted)}${partial}`;
  const rows = found.slice(0, maxListed).map(({ path, line, text }) => `${workspace.prefix}${path}:${line}: ${text}`);
  const more = found.length > maxListed ? `\n[${found.length - maxListed} more are not shown.]` : '';
  return `[${found.length} declarations of "${wanted}". Call read_symbol again with the path of the one you need.]\n${rows.join('\n')}${more}${partial}`;
}

// One function, class, or section by name: from its declaration (with the comments and decorators above it) to its end.
export async function readSymbol(workspace: Workspace, relative: string, name: unknown): Promise<string> {
  const wanted = wantedName(name);
  const text = await workspace.read(relative, true, maxParseBytes);
  if (!patternsFor(relative)) {
    throw new Error('read_symbol works on the same kinds of files as file_outline. Use read_file with a line range instead.');
  }
  const lines = text.split(/\r?\n/);
  const all = declarations(relative, lines, { word: named(wanted, markdownFile.test(relative) ? 'i' : '') });
  const declared = all.filter(line => !mentionsOnly(lines[line - 1], wanted));
  const found = declared.length ? declared : all;
  if (!found.length) {
    throw new Error(
      `No function, class, or heading named "${wanted}" in ${workspace.prefix}${relative}. Use file_outline to see what it contains.`
    );
  }
  const start = found[0];
  const end = symbolEnd(relative, lines, start);
  let from = start;
  // Comments, docblocks, decorators, and attributes directly above belong to it.
  while (
    from > 1 &&
    start - from < 30 &&
    /^\s*(\/\/|\/\*|\*|@|\[|#(?![#!])|--|""")/.test(lines[from - 2]) &&
    !markdownFile.test(relative)
  ) {
    from--;
  }
  const shown = await workspace.readLines(relative, from, Math.min(end, from + 1499));
  const others = found.slice(1, 6);
  const notes: string[] = [];
  if (end > from + 1499) notes.push(`[${wanted} continues to line ${end}. Read the rest with read_file.]`);
  if (others.length) {
    notes.push(`[Other declarations matching "${wanted}" start at line${others.length === 1 ? '' : 's'} ${others.join(', ')}.]`);
  }
  return [shown, ...notes].join('\n');
}
