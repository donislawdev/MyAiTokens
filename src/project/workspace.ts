// A folder the model may use: which paths in it are allowed, and reading files.
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { cutOffMessage, isCutOff, mediaLimits, sniffMedia } from '../media.ts';
import { allowedPath, verifyRoot } from './paths.ts';
import { errorCode, isInteger, isObject } from '../values.ts';

// The largest file that is held whole: to be changed, or to be opened in the Files tab. About 25,000 lines of code. Both versions of every
// change are saved, so it can be undone, and a higher limit would make the database grow quickly.
export const maxTextFile = 1e6;
export const textFileSize = '1 MB';
// The largest file read_file will stream through (the model still sees at most 1,500 lines per call).
const maxStreamBytes = 200e6;
// Opening a named pipe would wait for somebody to write into it. This way it opens at once and turns out not to be a file. Windows has no such
// pipes among its files, and no such setting.
const withoutWaiting = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
const notUtf8 = () =>
  new Error('This file is not valid UTF-8 text. It may be damaged, or saved in another encoding such as Windows-1250 or UTF-16.');

export class Workspace {
  readonly root: string;
  readonly prefix: string;
  // prefix is how the model names this folder in results: '' for the project, '@name/' for a folder added to the conversation.
  constructor(root: string, prefix = '') {
    this.root = root;
    this.prefix = prefix;
  }
  // The model (or the user) may give a full path such as C:\project\assets\logo.png. Inside the workspace it is the same as the relative path.
  relativize<T>(input: T): T | string {
    if (typeof input !== 'string' || !path.isAbsolute(input)) return input;
    const relative = path.relative(this.root, path.resolve(input));
    return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
      ? relative.split(path.sep).join('/')
      : input;
  }
  relativeInput<T>(input: T): T {
    if (!isObject(input)) return input;
    const result: Record<string, unknown> = { ...input };
    for (const key of ['path', 'new_path', 'directory']) if (typeof result[key] === 'string') result[key] = this.relativize(result[key]);
    return result as T;
  }
  // The part of a path that is on the disk, from the root on. No step of it may be a link.
  private async existing(segments: string[], allowNew: boolean): Promise<string> {
    let current = this.root;
    for (const [index, segment] of segments.entries()) {
      const next = path.join(current, segment);
      const info = await fs.lstat(next).catch((error: unknown) => {
        if (errorCode(error) === 'ENOENT' && allowNew) return null;
        throw error;
      });
      if (!info) break;
      if (info.isSymbolicLink()) throw new Error('Symbolic links and directory junctions are excluded.');
      if (index < segments.length - 1 && !info.isDirectory()) throw new Error('A parent path is not a directory.');
      current = next;
    }
    return current;
  }
  async resolve(relative: unknown, allowNew = false, checkIgnored = true): Promise<string> {
    await verifyRoot(this.root);
    if (!allowedPath(relative)) throw new Error('This path is outside the workspace or is excluded from model access.');
    const segments = relative.split(/[\\/]/);
    const existing = await this.existing(segments, allowNew);
    if (checkIgnored) {
      // A path that comes from outside (the model, an approved proposal) must pass the rules under its canonical spelling too:
      // on Windows a protected file can also be reached by its 8.3 short name (such as ENV~1 for .env). Paths from the project
      // listing are real names already, so the extra lookup is skipped for them.
      const canonical = path.relative(this.root, await fs.realpath(existing));
      const outside = canonical === '..' || canonical.startsWith(`..${path.sep}`) || path.isAbsolute(canonical);
      if (outside || (canonical && !allowedPath(canonical))) {
        throw new Error('This path is outside the workspace or is excluded from model access.');
      }
      // Files that .gitignore hides (docs, tools, local scripts) are still project files and can be read. Only the fixed exclusions above apply.
    }
    return path.join(this.root, ...segments);
  }
  // limit is the largest file read whole into memory. read_file is not bound by it: readLines streams the file.
  async read(relative: unknown, checkIgnored = true, limit = maxTextFile): Promise<string> {
    const data = await wholeFile(await this.resolve(relative, false, checkIgnored), limit);
    if (data.includes(0)) throw new Error('Binary files cannot be opened.');
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      throw notUtf8();
    }
  }
  // An image or PDF inside the project, or null for anything else (the caller then reads it as text).
  // The type comes from the file's bytes, so a renamed file is not taken for an image. The usual path rules apply.
  async media(relative: unknown): Promise<{ type: string; pdf: boolean; bytes: Buffer } | null> {
    if (typeof relative !== 'string' || !/\.(png|jpe?g|gif|webp|pdf)$/i.test(relative)) return null;
    const filename = await this.resolve(relative);
    const handle = await fs.open(filename, withoutWaiting);
    try {
      const info = await handle.stat();
      if (!info.isFile()) return null;
      const head = Buffer.alloc(12);
      const { bytesRead } = await handle.read(head, 0, 12, 0);
      const type = sniffMedia(head.subarray(0, bytesRead));
      if (!type) return null;
      const pdf = type === 'application/pdf';
      const limit = pdf ? mediaLimits.pdf : mediaLimits.image;
      if (info.size > limit) {
        throw new Error(
          `${relative} is ${(info.size / 1e6).toFixed(1)} MB. ${pdf ? 'PDF files' : 'Images'} above ${limit / 1e6} MB cannot be opened.`
        );
      }
      const bytes = await handle.readFile();
      if (isCutOff(bytes, type)) throw new Error(cutOffMessage(relative));
      return { type, pdf, bytes };
    } finally {
      await handle.close();
    }
  }
  // A numbered, bounded window of a file, so one large file cannot flood the conversation.
  // The file is streamed in 64 KB blocks and only the requested lines are kept, so a file of any length can be read in windows
  // (up to maxStreamBytes). A single line is cut at 2,000 characters and never held whole.
  async readLines(relative: string, start?: unknown, end?: unknown): Promise<string> {
    const filename = await this.resolve(relative);
    const info = await fs.stat(filename);
    if (!info.isFile()) throw new Error('Only text files can be opened.');
    if (info.size > maxStreamBytes) {
      throw new Error(
        `This file is ${(info.size / 1e6).toFixed(0)} MB, above the ${maxStreamBytes / 1e6} MB limit. Search it with search_files or use a command such as head or tail.`
      );
    }
    const first = isInteger(start) && start >= 1 ? start : 1;
    const last = isInteger(end) && end >= first ? Math.min(end, first + 1499) : first + 799;
    const { rows, shown, total } = await numberedLines(filename, first, last);
    const label = `${this.prefix}${relative}`;
    if (!total) return `[${label} is empty]`;
    if (first > total) throw new Error(`start_line ${first} is beyond the end of the file (${total} lines).`);
    const more =
      shown < total
        ? `\n[Showing lines ${first}-${shown} of ${total}. Call read_file again with start_line=${shown + 1} to continue.]`
        : '';
    return `[${label} · lines ${first}-${shown} of ${total}]\n${rows.join('\n')}${more}`;
  }
}
// What is checked is the file that is read, also when another one takes its name in between.
async function wholeFile(filename: string, limit: number): Promise<Buffer> {
  const handle = await fs.open(filename, withoutWaiting);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Only text files can be opened.');
    if (info.size > limit) {
      throw new Error(
        `This file is ${(info.size / 1e6).toFixed(1)} MB. Only text files up to ${limit / 1e6} MB can be opened whole. The model can read it in parts and search it.`
      );
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
// The lines from `first` to `last` with their numbers, as far as they fit, the number of the last one shown, and how many the file has.
async function numberedLines(filename: string, first: number, last: number): Promise<{ rows: string[]; shown: number; total: number }> {
  const rows: string[] = [];
  let size = 0;
  let shown = first - 1;
  let total = 0;
  let full = false;
  for await (const lines of streamedLines(filename)) {
    for (const line of lines) {
      total++;
      if (total < first || total > last || full) continue;
      const text = line.length > 2000 ? `${line.slice(0, 2000)}… [line truncated]` : line;
      const row = `${total}\t${text}`;
      if (rows.length && size + row.length > 80000) {
        full = true;
        continue;
      }
      rows.push(row);
      size += row.length + 1;
      shown = total;
    }
  }
  return { rows, shown, total };
}
// The lines of a file, many at once, because a step of its own for every line of a large file takes seconds.
async function* streamedLines(filename: string): AsyncGenerator<string[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const buffer = Buffer.alloc(65536);
  const handle = await fs.open(filename, 'r');
  const decode = (chunk?: Uint8Array) => {
    try {
      return decoder.decode(chunk, { stream: !!chunk });
    } catch {
      throw notUtf8();
    }
  };
  let carry = '';
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      if (chunk.includes(0)) throw new Error('Binary files cannot be opened.');
      const lines = (carry + decode(chunk)).split('\n');
      carry = (lines.pop() ?? '').slice(0, 4000); // The rest of a very long line is never shown.
      yield lines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
    }
    carry += decode();
    if (carry) yield [carry];
  } finally {
    await handle.close();
  }
}
