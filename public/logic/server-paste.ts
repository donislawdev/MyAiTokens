// What the page of an MCP server tells people to paste somewhere: the JSON of Claude Desktop, VS Code, and others, the TOML of Codex, a line
// such as `claude mcp add`, or only the command. Whatever it is, it ends up as the same few fields.
import { readCommandLine } from './command-line.ts';

export interface PastedServer {
  name: string;
  // The program and its arguments.
  words: string[];
  // Environment variables. One without a real value yet, such as YOUR_API_KEY, is empty.
  values: Record<string, string>;
}
// 'remote': it is reached through the internet. 'quote': a quote is not closed.
type Pasted = PastedServer[] | 'remote' | 'quote' | 'unknown';

type Fields = Record<string, unknown>;
const isText = (value: unknown): value is string => typeof value === 'string';
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const textsOf = (value: unknown) => (Array.isArray(value) ? value.filter(isText) : []);

// --- Names and values ---
export const nameRule = /^[a-z][a-z0-9-]{0,23}$/i;
const toName = (text: string) =>
  text
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^[^a-z]+/i, '')
    .slice(0, 24)
    .replace(/-$/, '');
const starters = new Set('npx npm pnpm yarn bun bunx deno node uv uvx pipx py docker podman cmd'.split(' '));
function isStarter(word: string): boolean {
  const program = word.toLowerCase().replace(/\.exe$/, '');
  return starters.has(program) || /^python[\d.]*$/.test(program);
}
const steps = /^(-.*|\/c|run|exec|dlx|x|tool)$/i;
const lastPart = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
// `npx -y @scope/server-files@latest` is a server called files.
export function nameFrom(words: string[]): string {
  const [program = '', ...args] = words;
  const started = isStarter(lastPart(program)) ? args.find(arg => !steps.test(arg) && !isStarter(arg)) : undefined;
  const what = lastPart(started ?? program);
  // Without the version, but a name may begin with @.
  const version = what.indexOf('@', 1);
  const base = (version < 0 ? what : what.slice(0, version)).replace(/\.(exe|js|mjs|cjs|ts|py|jar)$/i, '');
  return toName(base.replace(/^(mcp-server-|server-|mcp-)|(-mcp-server|-mcp|-server)$/gi, '')) || toName(base);
}
const isMissing = (value: string) => /^(<.*>|\$\{.*\}|\.\.\.|…|x{3,}|\*{3,})$/i.test(value) || /\byour[-_ ]/i.test(value) || !value.trim();
const valuesOf = (list: [string, string][]) => Object.fromEntries(list.map(([name, value]) => [name, isMissing(value) ? '' : value]));

// --- What to look at before the server starts ---
// A part of the command that somebody still has to replace, such as <folder> or /path/to/files.
export const unfinished = (words: string[]) => words.find(word => /<[^<>]+>|\$\{[^{}]+\}|\/path\/to\b|\\path\\to\b|\byour[-_]/i.test(word));
// A secret in the command is saved with it as plain text, and other programs on the computer can read it while the server runs.
export function secretIn(words: string[]): string | undefined {
  const isName = (word = '') => /^--?[\w-]*(key|token|secret|password|passwd)$/i.test(word);
  return words.find(
    (word, index) =>
      /^--?[\w-]*(key|token|secret|password|passwd)=./i.test(word) ||
      (isName(words[index - 1]) && !word.startsWith('-')) ||
      /^(sk-|ghp_|gho_|github_pat_|glpat-|xox[abp]-|AKIA)\w/.test(word) ||
      /:\/\/[^\s/:@]+:[^\s/@]+@/.test(word)
  );
}

// --- JSON ---
const comments = /("(?:[^"\\]|\\.)*")|\/\/.*|\/\*[^]*?\*\//g;
const lastCommas = /("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g;
const kept = (_: string, text = '') => text;
function readJson(text: string): Fields | null {
  const strict = text.replace(comments, kept).replace(lastCommas, kept);
  // Many pages show only the part between the outer braces.
  for (const candidate of [strict, `{${strict}}`]) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (isFields(value)) return value;
    } catch {
      /* The next way of reading it. */
    }
  }
  return null;
}
// The servers can be anywhere: under mcpServers, servers, or mcp, next to settings that have nothing to do with them.
function serversIn(value: Fields, name = '', depth = 0): [string, Fields][] {
  const isServer = isText(value.command) || Array.isArray(value.command) || [value.url, value.httpUrl, value.serverUrl].some(isText);
  if (isServer) return [[isText(value.name) ? value.name : name, value]];
  if (depth > 5) return [];
  return Object.entries(value).flatMap(([key, item]) => (isFields(item) ? serversIn(item, key, depth + 1) : []));
}
function fromFields([name, fields]: [string, Fields]): PastedServer | null {
  const { command, args } = fields;
  const env = [fields.env, fields.environment].find(isFields) ?? {};
  let words = isText(command) ? [command, ...textsOf(args)] : textsOf(command);
  // Some pages put the whole line into "command". A path may have spaces of its own.
  if (args === undefined && words.length === 1 && /^[\w.-]+\s/.test(words[0])) words = readCommandLine(words[0]) ?? words;
  if (!words[0]) return null;
  const values = Object.entries(env).flatMap(([key, value]): [string, string][] =>
    ['string', 'number', 'boolean'].includes(typeof value) ? [[key, String(value)]] : []
  );
  return { name, words, values: valuesOf(values) };
}

// --- TOML, as Codex has it ---
const text = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
const tomlComments = new RegExp(`(${text})|#.*`, 'g');
const tomlHeader = /^[ \t]*\[mcp_servers\.("[^"\n]+"|'[^'\n]+'|[\w-]+)(\.env)?\][ \t]*$/;
const tomlText = (raw: string) => (raw.startsWith('"') ? String(JSON.parse(raw)) : raw.slice(1, -1));
const tomlTexts = (part = '') => [...part.matchAll(new RegExp(text, 'g'))].map(([raw]) => tomlText(raw));
const tomlPairs = (part = '') =>
  [...part.matchAll(new RegExp(String.raw`([\w-]+)[ \t]*=[ \t]*(${text})`, 'g'))].map(([, key, raw]): [string, string] => [
    key,
    tomlText(raw)
  ]);
function readToml(source: string): [string, Fields][] {
  const found = new Map<string, Fields>();
  const sections = source.replace(tomlComments, kept).split(/^(?=[ \t]*\[[\w."'-]+\][ \t]*$)/m);
  for (const section of sections) {
    const [head, ...rest] = section.split('\n');
    const header = tomlHeader.exec(head.trimEnd());
    if (!header) continue;
    const name = header[1].replace(/^["']|["']$/g, '');
    const body = rest.join('\n');
    const fields = found.get(name) ?? { env: {} };
    found.set(name, fields);
    if (header[2]) Object.assign(fields.env as Fields, Object.fromEntries(tomlPairs(body)));
    else {
      const one = (key: string) => new RegExp(String.raw`^[ \t]*${key}[ \t]*=[ \t]*(${text})`, 'm').exec(body)?.[1];
      const [command, url] = [one('command'), one('url')];
      if (command) fields.command = tomlText(command);
      if (url) fields.url = tomlText(url);
      fields.args = tomlTexts(new RegExp(String.raw`^[ \t]*args[ \t]*=[ \t]*\[((?:[\s,]|${text})*)\]`, 'm').exec(body)?.[1]);
      Object.assign(fields.env as Fields, Object.fromEntries(tomlPairs(/^[ \t]*env[ \t]*=[ \t]*\{(.*)\}/m.exec(body)?.[1])));
    }
  }
  return [...found].filter(([, fields]) => fields.command !== undefined || fields.url !== undefined);
}

// --- Lines for a terminal ---
const pair = /^([A-Za-z_]\w*)=([^]*)$/;
const asPair = (word: string): [string, string] => {
  const [, name = '', value = ''] = pair.exec(word) ?? [];
  return [name, value];
};
// Some take one after each -e, and others all of them after one.
function takePairs(words: string[]): [string, string][] {
  const end = words.findIndex(word => !pair.test(word));
  return words.splice(0, end < 0 ? words.length : end).map(asPair);
}
const withValue = /^(-s|--scope|-t|--transport|-H|--header|--timeout|--description|--include-tools|--exclude-tools|--type|--cwd)$/;
const isRemote = /^(http|sse|streamable-http|--url(=.*)?|--transport=(http|sse|streamable-http))$/;
// `claude mcp add`, `codex mcp add`, `gemini mcp add`: options, the name, more options, and then the command.
function readAdd(words: string[]): PastedServer | 'remote' {
  const pairs: [string, string][] = [];
  const rest = [...words];
  let name = '';
  while (rest.length) {
    const word = rest.shift() ?? '';
    if (isRemote.test(word)) return 'remote';
    if (word === '--') break;
    if (/^(-e|--env)$/.test(word)) pairs.push(...takePairs(rest));
    else if (word.startsWith('--env=')) pairs.push(asPair(word.slice(6)));
    else if (withValue.test(word) && !isRemote.test(rest[0] ?? '')) rest.shift();
    else if (!word.startsWith('-') && name) {
      rest.unshift(word);
      break;
    } else if (!word.startsWith('-')) name = word;
  }
  return { name, words: rest, values: valuesOf(pairs) };
}
function readLine(line: string): Pasted {
  const words = readCommandLine(line.replace(/^\s*[$>]\s+/, ''));
  if (!words) return 'quote';
  // `code --add-mcp '{…}'` and `claude mcp add-json name '{…}'` carry the JSON inside the line.
  const inside = words.findIndex(word => word.startsWith('{'));
  const json = inside > 0 ? readJson(words[inside]) : null;
  if (json) return fromEntries(serversIn(json, words[inside - 1]));
  const start = words.findIndex((word, at) => at < 4 && word === 'mcp' && words[at + 1] === 'add');
  if (start >= 0) {
    const added = readAdd(words.slice(start + 2));
    return added === 'remote' ? added : checked([added]);
  }
  const first = words.findIndex(word => !pair.test(word));
  return checked([
    { name: '', words: first < 0 ? [] : words.slice(first), values: valuesOf(words.slice(0, Math.max(0, first)).map(asPair)) }
  ]);
}

// --- All of them ---
// The app starts npx and npm by itself, without the cmd that other apps need for them on Windows.
const withoutCmd = (words: string[]) =>
  /^cmd(\.exe)?$/i.test(words[0] ?? '') && /^\/c$/i.test(words[1] ?? '') && /^(npx|npm)$/i.test(words[2] ?? '') ? words.slice(2) : words;
function checked(servers: PastedServer[]): Pasted {
  const real = servers.filter(({ words }) => words.length > 0);
  if (!real.length) return 'unknown';
  if (real.every(({ words }) => /^(https?|wss?):\/\//i.test(words[0]))) return 'remote';
  return real.map(({ name, words, values }) => ({ name: toName(name) || nameFrom(words), words: withoutCmd(words), values }));
}
function fromEntries(entries: [string, Fields][]): Pasted {
  const servers = entries.map(fromFields).filter(server => server !== null);
  return !servers.length && entries.length ? 'remote' : checked(servers);
}
const longestPaste = 50000;
export function readPasted(source: string): Pasted {
  const pasted = source.trim();
  if (!pasted || pasted.length > longestPaste) return 'unknown';
  try {
    const json = /^[{"]/.test(pasted) ? readJson(pasted) : null;
    const entries = json ? serversIn(json) : readToml(pasted);
    if (entries.length) return fromEntries(entries);
    return json || /^[{[]/.test(pasted) ? 'unknown' : readLine(pasted);
  } catch {
    return 'unknown';
  }
}
