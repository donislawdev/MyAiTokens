// The shape of the code: how long, how deep, and how complicated a part of it may get. A project that lives for decades does not become
// unreadable in one change but in a thousand, each of them a little over what the last one allowed. So the limits are numbers, and they
// only move one way.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isBinaryExpression,
  isBreakStatement,
  isCallExpression,
  isClassDeclaration,
  isConditionalExpression,
  isContinueStatement,
  isIdentifier,
  isIfStatement,
  isParenthesizedExpression,
  isStringLiteral,
  isTemplateExpression,
  isFunctionLike,
  SyntaxKind,
  type Node
} from 'typescript/ast';
import { code, commentsOf, every, functionsOf, lineAt, parse, visit, type Code } from './support/code.ts';

const limits = {
  // How much one has to keep in mind to follow a function: every branch counts, and one inside another counts more. It is counted like the
  // "cognitive complexity" of SonarQube, but a function inside a function is counted by itself.
  complexity: 15,
  // Ifs, loops, switches, and tries inside each other.
  depth: 4,
  parameters: 5,
  // From the first line of a function to the last, with everything inside it. `describe` only holds tests together.
  'lines of a function': 100,
  'lines of a file': 500,
  'members of a class': 25
};
type Kind = keyof typeof limits;

// A list of texts is read by looking a text up, so its length makes nothing harder.
const lists = ['public/texts/en.ts'];

// What was over a limit when the limits came, on 2026-12-23. An entry gets smaller or goes away. Do not add one and do not raise one: cut the
// function or the file where it does two things. The lines are rounded up to ten, so that not every small change ends here.
const known: Record<string, Partial<Record<Kind, number>>> = {
  // Runs as a whole inside the page it looks at, so it cannot call a function that stands outside it.
  'scripts/faults.ts faults': { complexity: 41 },
  // One place for everything that is saved. It could be divided by what it saves: conversations, spending, batches.
  'src/data/store.ts Store': { 'members of a class': 61 },
  'public/views/folder-picker.ts FolderPicker': { 'members of a class': 31 },
  'src/server/connection.ts Connections': { 'members of a class': 27 }
};

// How often one condition with ? and : stands inside another, and one template inside another. Both are hard to read, and an if or a name for
// the inner one always helps. The numbers are exact: whoever removes one lowers the number, so that the next one cannot come back unseen.
const nested = { conditions: 29, templates: 24 };

const { AmpersandAmpersandToken, BarBarToken, CatchClause, ConditionalExpression, SwitchStatement, TryStatement } = SyntaxKind;
const loops = [
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement
];
const branches = [...loops, CatchClause, SwitchStatement, ConditionalExpression];

const isElse = (node: Node) => isIfStatement(node.parent) && node.parent.elseStatement === node;
function above(node: Node): Node {
  let up = node.parent;
  while (isParenthesizedExpression(up)) up = up.parent;
  return up;
}
// `a && b && c` is one thought. `a && b || c` is two.
const startsLogic = (node: Node) =>
  isBinaryExpression(node) &&
  [AmpersandAmpersandToken, BarBarToken].includes(node.operatorToken.kind) &&
  !(isBinaryExpression(above(node)) && (above(node) as typeof node).operatorToken.kind === node.operatorToken.kind);

function complexityOf(made: Node): number {
  let score = 0;
  const walk = (node: Node, outside: number) => {
    if (node !== made && isFunctionLike(node)) return;
    // What an if decides about is one deeper than the if. An `else if` goes on beside it.
    const decided = isIfStatement(node.parent) && node.parent.expression !== node && !(isElse(node) && isIfStatement(node));
    const depth = decided ? outside + 1 : outside;
    if (isElse(node)) score++;
    else if (isIfStatement(node) || branches.includes(node.kind)) score += 1 + depth;
    if (startsLogic(node) || ((isBreakStatement(node) || isContinueStatement(node)) && node.label)) score++;
    node.forEachChild(child => walk(child, branches.includes(node.kind) ? depth + 1 : depth));
  };
  walk(made, 0);
  return score;
}
function depthOf(made: Node): number {
  let deepest = 0;
  const walk = (node: Node, depth: number) => {
    if (node !== made && isFunctionLike(node)) return;
    const deeper = (isIfStatement(node) && !isElse(node)) || [...loops, SwitchStatement, TryStatement].includes(node.kind);
    const here = deeper ? depth + 1 : depth;
    deepest = Math.max(deepest, here);
    node.forEachChild(child => walk(child, here));
  };
  walk(made, 0);
  return deepest;
}

// How a function is called in the list above: its own name with that of its class, or what it is given to, such as `test('a title')`.
function nameOf(node: Node): string {
  const own = (node as { name?: Node }).name;
  const inClass = isClassDeclaration(node.parent) ? `${node.parent.name?.text}.` : '';
  if (own && isIdentifier(own)) return inClass + own.text;
  if (node.kind === SyntaxKind.Constructor) return `${inClass}constructor`;
  const { parent } = node;
  if (!parent || parent.kind === SyntaxKind.SourceFile) return 'the file itself';
  if (isCallExpression(parent) && isIdentifier(parent.expression)) {
    const [title] = parent.arguments;
    return `${parent.expression.text}(${title && isStringLiteral(title) ? `'${title.text}'` : ''})`;
  }
  return nameOf(parent);
}
const tens = (lines: number) => Math.ceil(lines / 10) * 10;
interface Measured {
  where: string;
  kind: Kind;
  value: number;
}
function measure(file: Code): Measured[] {
  const found: Measured[] = [];
  const add = (name: string, kind: Kind, value: number) => found.push({ where: name ? `${file.path} ${name}` : file.path, kind, value });
  const start = (node: Node) => lineAt(file, node.getStart(file.tree));
  add('', 'lines of a file', tens(file.text.split('\n').length - 1));
  for (const made of functionsOf(file)) {
    if (!('body' in made) || !made.body) continue;
    const name = nameOf(made);
    add(name, 'complexity', complexityOf(made));
    add(name, 'depth', depthOf(made));
    add(name, 'parameters', made.parameters.length);
    if (!name.startsWith('describe(')) add(name, 'lines of a function', tens(lineAt(file, made.end) - start(made) + 1));
  }
  for (const made of every(file, isClassDeclaration)) add(made.name?.text ?? '', 'members of a class', made.members.length);
  return found;
}
// What is over its limit, the largest of each name.
function over(measured: Measured[]) {
  const found: typeof known = {};
  for (const { where, kind, value } of measured) {
    if (value <= limits[kind] || (kind === 'lines of a file' && lists.includes(where))) continue;
    found[where] = { ...found[where], [kind]: Math.max(value, found[where]?.[kind] ?? 0) };
  }
  return found;
}

test('no function, file, or class is larger or more complicated than the limits allow', () => {
  const measured = code.flatMap(measure);
  assert.ok(measured.length > 15000, `only ${measured.length} numbers were measured`);
  // A new name here is over a limit. A name that is only in `known`, or with a larger number there, has become better: say so there.
  assert.deepEqual(over(measured), known);
});

function nestedIn(file: Code) {
  const count = { conditions: 0, templates: 0 };
  visit(file.tree, node => {
    if (isConditionalExpression(node) && isConditionalExpression(above(node))) count.conditions++;
    if (!isTemplateExpression(node)) return;
    for (let up = node.parent; up && !isFunctionLike(up); up = up.parent) {
      if (isTemplateExpression(up)) {
        count.templates++;
        return;
      }
    }
  });
  return count;
}
test('conditions inside conditions and templates inside templates only get fewer', () => {
  const counted = code.map(nestedIn);
  const sum = (kind: keyof typeof nested) => counted.reduce((total, one) => total + one[kind], 0);
  assert.deepEqual({ conditions: sum('conditions'), templates: sum('templates') }, nested);
});

// Prettier breaks lines of code at 140 characters, but leaves comments alone.
const wideComments = (file: Code) =>
  commentsOf(file).flatMap(({ text, line }) =>
    text.split('\n').flatMap((part, index) => (part.length > 145 ? [`${file.path}:${line + index}`] : []))
  );
test('a comment fits on the screen', () => {
  assert.deepEqual(code.flatMap(wideComments), []);
});

test('the measures notice what they are there for', () => {
  const only = (text: string) => measure(parse('a.ts', text));
  const value = (text: string, kind: Kind) => Math.max(...only(text).flatMap(one => (one.kind === kind ? [one.value] : [])));
  const within = (inner: string) => `function f() { ${inner} }`;
  const cases: [string, number][] = [
    ['return 1;', 0],
    ['if (a) b();', 1],
    ['if (a) b(); else c();', 2],
    ['if (a) b(); else if (c) d(); else e();', 3],
    ['if (a) { if (b) c(); }', 3],
    ['if (a) if (b) c();', 3],
    ['for (const a of b) { if (a) { while (c) d(); } }', 6],
    ['return a && b && c;', 1],
    ['return (a && b) || c;', 2],
    ['if (a && b) c();', 2],
    ['return a ? b : c ? d : e;', 3],
    ['switch (a) { case 1: return b ? 1 : 2; }', 3],
    ['try { a(); } catch { if (b) c(); }', 3],
    // A function inside is counted by itself.
    ['if (a) b(() => { if (c) d(); });', 1]
  ];
  for (const [inner, wanted] of cases) assert.equal(value(within(inner), 'complexity'), wanted, inner);
  assert.equal(value(within('if (a) { for (;;) { try { b(); } finally { while (c) d(); } } }'), 'depth'), 4);
  assert.equal(value('const f = (a, b, c, d, e, g) => a;', 'parameters'), 6);
  assert.equal(value(`class A { ${'a() {}\n'.repeat(26)} }`, 'members of a class'), 26);
  assert.deepEqual(over(only(`class Big { long() {${'\n'.repeat(600)}} }\ntest('a title', () => {${'\n'.repeat(101)}});`)), {
    'a.ts': { 'lines of a file': 710 },
    'a.ts Big.long': { 'lines of a function': 610 },
    "a.ts test('a title')": { 'lines of a function': 110 }
  });
  assert.deepEqual(nestedIn(parse('a.ts', 'a ? b : (c ? d : e); `a ${`b ${c}`} ${list.map(d => `e ${d}`)}`;')), {
    conditions: 1,
    templates: 1
  });
  assert.deepEqual(wideComments(parse('a.ts', `a();\n// ${'a'.repeat(200)}\n'${'a'.repeat(200)}';`)), ['a.ts:2']);
});
