// Quick checks that save the model a step: a syntax check right after a file is saved, and the full output of long commands,
// kept so the model can look into the middle without running the command again.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { capture } from './commands.ts';
import { maxTextFile } from './workspace.ts';
import { errorMessage, isInteger } from '../values.ts';

// --- Syntax check after an edit ---
// A problem is reported only when the edit introduced it: if the file did not pass before either (JSX in a .js file,
// JSON with comments, a file that was already broken), nothing is said, so the model is not sent chasing false alarms.
let pythonWorks: boolean | null = null;
const limits = { timeout: 10000, maxBytes: 8000 };
async function checkWithProgram(extension: string, text: string, run: (file: string) => Promise<string | null>) {
  // A folder that only this user can open. The one around it belongs to everybody on Linux and macOS.
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'my-ai-tokens-check-'));
  const file = path.join(folder, `file${extension}`);
  try {
    await fs.writeFile(file, text);
    return await run(file);
  } finally {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
const cleanMessage = (output: string, file: string, name: string) =>
  output
    .split(file)
    .join(name)
    .replaceAll('\r', '')
    .split('\n')
    .filter(line => line.trim() && !/^\s+at\s|^Node\.js v\d/.test(line))
    .slice(0, 8)
    .join('\n')
    .slice(0, 1200);
// The problem with one text, '' when it is fine, or null when it cannot be checked.
async function problemIn(name: string, text: string): Promise<string | null> {
  const extension = path.extname(name).toLowerCase();
  if (extension === '.json') {
    if (/(^|\/)(tsconfig|jsconfig)[^/]*\.json$|\.vscode\/|devcontainer\.json$/i.test(name)) return null; // These allow comments.
    try {
      JSON.parse(text.replace(/^\uFEFF/, ''));
      return '';
    } catch (error) {
      return errorMessage(error);
    }
  }
  if (['.js', '.mjs', '.cjs'].includes(extension)) {
    return checkWithProgram(extension, text, async file => {
      const result = await capture(process.execPath, ['--check', file], path.dirname(file), limits);
      if (result.timedOut) return null;
      return result.code === 0 ? '' : cleanMessage(result.output, file, name);
    });
  }
  if (extension === '.py') {
    if (pythonWorks === false) return null;
    return checkWithProgram(extension, text, async file => {
      let result;
      // -I: only what came with Python is imported, not a file with the same name in the current folder.
      try {
        result = await capture(
          'python',
          ['-I', '-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])', file],
          path.dirname(file),
          limits
        );
      } catch {
        pythonWorks = false;
        return null;
      }
      if (result.code === 0) {
        pythonWorks = true;
        return '';
      }
      // Anything other than a syntax error (Python missing, the Windows Store placeholder) means it cannot be checked.
      if (!/SyntaxError|IndentationError|TabError/.test(result.output)) return null;
      pythonWorks = true;
      return cleanMessage(result.output, file, name);
    });
  }
  return null;
}
export async function syntaxProblem(name: string, after: unknown, before?: unknown): Promise<string | null> {
  if (typeof after !== 'string' || after.length > maxTextFile) return null;
  try {
    const now = await problemIn(name, after);
    if (!now) return null;
    if (typeof before === 'string' && (await problemIn(name, before)) !== '') return null;
    return now;
  } catch {
    return null;
  }
}

// --- Full output of long commands ---
// Kept in memory for the conversation that ran the command, the latest 30 only; they are gone after a restart.
export class Outputs {
  items = new Map<string, { sessionId: string; text: string }>();
  readonly max: number;
  constructor(max = 30) {
    this.max = max;
  }
  keep(sessionId: string, text: string): string {
    const id = randomBytes(4).toString('hex');
    this.items.set(id, { sessionId, text });
    while (this.items.size > this.max) this.items.delete([...this.items.keys()][0]);
    return id;
  }
  // A window of the output by character offset, or the lines that contain a text (with line numbers).
  read(
    sessionId: string,
    id: unknown,
    { offset, limit = 20000, contains }: { offset?: unknown; limit?: unknown; contains?: unknown } = {}
  ): string {
    const item = this.items.get(String(id));
    if (item?.sessionId !== sessionId) {
      throw new Error(
        `The output "${id}" is no longer available (only the latest 30 are kept, until the app restarts). Run the command again if you need it.`
      );
    }
    const text = item.text;
    if (typeof contains === 'string' && contains) {
      const needle = contains.toLowerCase();
      const rows: string[] = [];
      text.split(/\r?\n/).forEach((line, index) => {
        if (rows.length < 200 && line.toLowerCase().includes(needle)) rows.push(`${index + 1}: ${line.slice(0, 400)}`);
      });
      return rows.length
        ? `[${rows.length}${rows.length === 200 ? '+' : ''} lines of ${text.length.toLocaleString('en-US')} characters contain "${contains}"]\n${rows.join('\n')}`
        : `No line of the output contains "${contains}".`;
    }
    const size = Math.min(50000, Math.max(1000, isInteger(limit) ? limit : 20000));
    const from = Math.min(text.length, Math.max(0, isInteger(offset) ? offset : 0));
    const part = text.slice(from, from + size);
    const next = from + part.length;
    return `[Characters ${from.toLocaleString('en-US')}–${next.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')}]\n${part}${next < text.length ? `\n[Continue with offset ${next}.]` : ''}`;
  }
}
