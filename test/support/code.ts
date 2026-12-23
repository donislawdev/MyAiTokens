// The project's own code as syntax trees, for the tests that guard its shape, its order, and its way to the network.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { after } from 'node:test';
import { API } from 'typescript/sync';
import { getLeadingCommentRanges, getTrailingCommentRanges } from 'typescript/ast/scanner';
import { isFunctionLike, type Node, type SourceFile } from 'typescript/ast';

export const root = path.join(import.meta.dirname, '..', '..');
export const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

// Everything Git has or would take with the next "git add". A downloaded archive has no history to ask, so there it is what lies in the
// folders with code.
export const hasHistory = existsSync(path.join(root, '.git'));
function listed(): string[] {
  if (hasHistory) {
    const listing = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
    return execFileSync('git', listing, { cwd: root, encoding: 'utf8' }).split('\0');
  }
  const entries = ['.github', 'packaging', 'public', 'scripts', 'src', 'test'].flatMap(folder =>
    readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' }).map(name => path.join(folder, name))
  );
  return [...readdirSync(root), ...entries].map(name => name.split(path.sep).join('/'));
}
const isFile = (file: string) => !!statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile();
export const files = [...new Set(listed())].filter(file => file && isFile(file)).sort();

export interface Code {
  path: string;
  text: string;
  tree: SourceFile;
}
const api = new API();
after(() => api.close());
// `file` is only a name here, so a test can also read code that it wrote itself.
export function parse(file: string, text: string): Code {
  return { path: file, text, tree: api.createSourceFile(`/${file}`, text).sourceFile };
}
export const code: Code[] = files.filter(file => file.endsWith('.ts')).map(file => parse(file, read(file)));

export const lineAt = ({ text }: Code, position: number) => text.slice(0, position).split('\n').length;
export function visit(node: Node, look: (node: Node) => void) {
  look(node);
  node.forEachChild(child => visit(child, look));
}
export function every<T extends Node>(file: Code, is: (node: Node) => node is T): T[] {
  const found: T[] = [];
  visit(file.tree, node => {
    if (is(node)) found.push(node);
  });
  return found;
}
export const functionsOf = (file: Code) => every(file, isFunctionLike);

interface Comment {
  text: string;
  line: number;
}
// Every comment, once. One stands before a node, behind it on the same line, or before the bracket that closes a list.
export function commentsOf(file: Code): Comment[] {
  const found = new Map<number, Comment>();
  const add = (ranges: readonly { pos: number; end: number }[] | undefined) => {
    for (const { pos, end } of ranges ?? []) found.set(pos, { text: file.text.slice(pos, end), line: lineAt(file, pos) });
  };
  const look = (node: Node) => {
    add(getLeadingCommentRanges(file.text, node.pos));
    add(getTrailingCommentRanges(file.text, node.end));
    node.forEachChild(look, list => {
      add(getLeadingCommentRanges(file.text, list.end));
      add(getTrailingCommentRanges(file.text, list.end));
      list.forEach(look);
      return undefined;
    });
  };
  look(file.tree);
  return [...found.values()].sort((a, b) => a.line - b.line);
}
