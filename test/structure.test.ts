// Rules about the code itself that a type check cannot see.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isStringLiteral,
  isVariableStatement,
  SyntaxKind,
  type Node
} from 'typescript/ast';
import { providers } from '../src/providers/registry.ts';
import { code, every, parse, read, visit, type Code } from './support/code.ts';

// Where a provider's name is not about the provider: names of files and folders, of packages, and how a text addresses an AI.
const elsewhere = ['src/project/packages.ts', 'src/safety.ts'];
const names = [...new Set(providers.flatMap(({ id, assistant, company }) => [id, assistant, company]))];
// Google Chrome is a browser here.
const named = (text: string) =>
  text
    .replace(/CLAUDE\.md|\.claude(-workbench)?\b|'\.claude-workbench'|google(', '| |-)chrome/gi, '')
    .split('\n')
    .flatMap((line, index) =>
      new RegExp(`\\b(${names.join('|')})`, 'i').test(line) ? [`${index + 1}: ${line.trim().slice(0, 120)}`] : []
    );

test('only src/providers knows the providers by name, so a new one needs no change anywhere else', () => {
  const files = code.filter(file => /^src\/(?!providers\/)/.test(file.path) && !elsewhere.includes(file.path));
  assert.ok(files.length > 30);
  for (const file of files) assert.deepEqual(named(file.text), [], file.path);
  // The check itself notices a name in code, in a comment, and in a model.
  assert.equal(
    named(
      `// CLAUDE.md is a file.\nif (error.message.includes('${names[1]}')) retry();\n// ${names[0]} does this\nconst model = 'claude-sonnet-5-5';`
    ).length,
    3
  );
});

// What the components are made of, and what works without being seen.
const behind = [
  'copy',
  'follow',
  'outside',
  'place',
  'rescueToasts',
  'revealed',
  'searchFrom',
  'startTooltips',
  'topLayer',
  'working',
  'writeMarkdown',
  'openMenu'
];
test('every shared component of the page is in the catalogue', () => {
  const parts = code.filter(file => file.path.startsWith('public/parts/'));
  const components = parts
    .map(file => file.text)
    .flatMap(text => [...text.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map(([, name]) => name))
    .filter(name => !behind.includes(name));
  const missing = (catalogue: string) => components.filter(name => !new RegExp(`\\b${name}\\(`).test(catalogue));
  assert.ok(components.length > 15);
  assert.deepEqual(missing(read('scripts/catalogue/catalogue.ts')), []);
  assert.ok(missing('button()').includes('chooser')); // The check itself notices a missing one.
});

// --- Who may use whom ---
interface Import {
  // A file of the project, or the name of a module from outside.
  to: string;
  // What it takes from there. '*' is everything.
  names: string[];
  // Only for the type check. Nothing is loaded when the program runs.
  types: boolean;
}
function importsOf(file: Code): Import[] {
  const found: Import[] = [];
  const add = (target: Node, names: string[], types = false) => {
    if (!isStringLiteral(target)) return;
    const near = target.text.startsWith('.');
    found.push({ to: near ? path.posix.join(path.posix.dirname(file.path), target.text) : target.text, names, types });
  };
  visit(file.tree, node => {
    if (isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier, ['*'], node.isTypeOnly);
    if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) add(node.arguments[0], ['*']);
    if (!isImportDeclaration(node)) return;
    const { importClause: clause, moduleSpecifier } = node;
    const bindings = clause?.namedBindings;
    if (!bindings || !isNamedImports(bindings)) {
      add(moduleSpecifier, clause ? ['*'] : []);
      return;
    }
    const all = clause.phaseModifier !== undefined;
    const names = (types: boolean) =>
      bindings.elements.flatMap(one => ((all || one.isTypeOnly) === types ? [(one.propertyName ?? one.name).text] : []));
    for (const types of [true, false]) if (names(types).length) add(moduleSpecifier, names(types), types);
  });
  return found;
}
const imports = new Map(code.map(file => [file.path, importsOf(file)]));

// The parts of the program from the bottom to the top. A part uses what is named here and itself, so that each can be understood, tested,
// and replaced without the ones above it. `types` may only be looked at by the type check: the page cannot load a file of the server.
const common = ['src/values.ts', 'src/safety.ts', 'src/media.ts', 'src/types.ts', 'src/mcp-types.ts', 'src/page-data.ts'];
const engine = [...common, 'src/providers/', 'src/data/', 'src/costs/', 'src/project/', 'src/conversation/'];
const page = ['public/texts/', 'public/logic/', 'public/core/'];
const layers: { part: string[]; uses?: string[]; types?: string[] }[] = [
  { part: common, types: ['src/providers/', 'src/project/', 'src/costs/', 'src/conversation/', 'src/data/'] },
  { part: ['src/providers/'], uses: common },
  { part: ['src/data/'], uses: [...common, 'src/providers/'] },
  { part: ['src/project/'], uses: [...common, 'src/data/location.ts'] },
  { part: ['src/costs/'], uses: [...common, 'src/providers/'], types: ['src/data/'] },
  { part: ['src/conversation/'], uses: engine },
  { part: ['src/mcp/'], uses: [...common, 'src/project/'] },
  { part: ['src/agent/'], uses: [...engine, 'src/mcp/'] },
  { part: ['src/server/'], uses: [...engine, 'src/mcp/', 'src/agent/', 'public/core/brand.ts', 'package.json'] },
  { part: ['server.ts'], uses: ['src/', 'public/core/brand.ts', 'package.json'] },
  { part: ['public/texts/'] },
  { part: ['public/logic/'], uses: ['public/texts/'], types: ['src/', 'public/core/'] },
  { part: ['public/core/'], uses: ['public/texts/', 'public/logic/'], types: ['src/'] },
  { part: ['public/parts/'], uses: page, types: ['src/'] },
  { part: ['public/actions/'], uses: [...page, 'public/parts/'], types: ['src/'] },
  { part: ['public/views/'], uses: [...page, 'public/parts/', 'public/actions/'], types: ['src/'] },
  { part: ['public/app.ts', 'public/boot.ts'], uses: ['public/'], types: ['src/'] }
];
const inside = (file: string, places: string[] = []) =>
  places.some(place => (place.endsWith('/') ? file.startsWith(place) : file === place));
function wrongWay(from: string, { to, types }: Import): boolean {
  const layer = layers.find(({ part }) => inside(from, part));
  if (!layer) return true;
  if (to.startsWith('node:')) return from.startsWith('public/');
  return !inside(to, layer.part) && !inside(to, layer.uses) && !(types && inside(to, layer.types));
}
const program = code.filter(file => /^(src|public)\/|^server\.ts$/.test(file.path));
test('each part of the program uses only the parts below it, and nothing from outside but Node', () => {
  const found = program.flatMap(({ path: from }) => imports.get(from)!.map(one => ({ from, ...one })));
  assert.ok(found.length > 700, `only ${found.length} imports were found`);
  assert.deepEqual(
    found.filter(one => wrongWay(one.from, one)).map(({ from, to, names }) => `${from} takes ${names.join(', ')} from ${to}`),
    []
  );
  // The check notices each way to take something.
  const taken = importsOf(
    parse(
      'src/providers/new.ts',
      `import { a, type B } from '../server/app.ts'; import * as c from 'left-pad'; import type { D } from '../types.ts';
      export * from '../agent/turn.ts'; await import('../server/state.ts'); import '../data/store.ts';`
    )
  );
  assert.deepEqual(
    taken.filter(one => wrongWay('src/providers/new.ts', one)).map(({ to, names, types }) => [to, names.join(), types]),
    [
      ['src/server/app.ts', 'B', true],
      ['src/server/app.ts', 'a', false],
      ['left-pad', '*', false],
      ['src/agent/turn.ts', '*', false],
      ['src/server/state.ts', '*', false],
      ['src/data/store.ts', '', false]
    ]
  );
  assert.ok(wrongWay('public/parts/button.ts', { to: 'src/values.ts', names: ['isText'], types: false }));
  assert.ok(wrongWay('src/new/place.ts', { to: 'src/values.ts', names: ['isText'], types: false }));
});

// The files that need each other to be loaded, each circle once.
function circles(needs: Map<string, string[]>): string[] {
  const found: string[] = [];
  const finished = new Set<string>();
  const walk = (file: string, way: string[]) => {
    if (way.includes(file)) found.push([...way.slice(way.indexOf(file)), file].join(' -> '));
    if (way.includes(file) || finished.has(file)) return;
    for (const next of needs.get(file) ?? []) walk(next, [...way, file]);
    finished.add(file);
  };
  for (const file of needs.keys()) walk(file, []);
  return found;
}
test('no two files need each other to be loaded', () => {
  const loaded = (list: Import[]) => list.flatMap(({ to, types }) => (types ? [] : [to]));
  assert.deepEqual(circles(new Map([...imports].map(([file, list]) => [file, loaded(list)]))), []);
  assert.deepEqual(
    circles(
      new Map([
        ['a', ['b', 'd']],
        ['b', ['c']],
        ['c', ['b']],
        ['d', ['c']]
      ])
    ),
    ['b -> c -> b']
  );
});

// --- What nobody uses ---
// Names that a file offers to others.
function exportsOf(file: Code): string[] {
  return file.tree.statements.flatMap((node): string[] => {
    if (!(node as { modifiers?: readonly Node[] }).modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)) return [];
    if (!isVariableStatement(node)) return [(node as { name?: { text: string } }).name?.text ?? 'default'];
    return node.declarationList.declarations.flatMap(({ name }) => (isIdentifier(name) ? [name.text] : [`${name.getText(file.tree)}`]));
  });
}
const wordsOf = (file: Code) => every(file, isIdentifier).map(({ text }) => text);
const isTest = (file: string) => file.startsWith('test/');
function unused(all: Code[], takes: (file: Code) => Import[]): string[] {
  const words = new Map(all.map(file => [file.path, wordsOf(file)]));
  // Who takes a name. With everything of a file in one variable, the name has to stand somewhere in the file that has it.
  const users = new Map<string, Set<string>>();
  for (const file of all) {
    for (const { to, names } of takes(file)) {
      for (const name of names[0] === '*' ? words.get(file.path)! : names) {
        const key = `${to} ${name}`;
        users.set(key, (users.get(key) ?? new Set()).add(file.path));
      }
    }
  }
  return all.flatMap(file =>
    exportsOf(file).flatMap(name => {
      const by = [...(users.get(`${file.path} ${name}`) ?? [])];
      const here = words.get(file.path)!.filter(word => word === name).length > 1;
      // A test alone does not keep something alive, unless the file itself uses it.
      return by.some(user => !isTest(user) || isTest(file.path)) || (by.length && here) ? [] : [`${file.path} ${name}`];
    })
  );
}
test('everything that a file offers is used by another one, and not only by a test', () => {
  assert.deepEqual(
    unused(code, file => imports.get(file.path)!),
    []
  );
  const files = [
    parse('src/a.ts', 'export const one = 1; export function two() {} export class Three {} export const four = 4; two(); four;'),
    parse('src/b.ts', "import { one } from './a.ts'; one;"),
    parse('test/c.test.ts', "import * as all from '../src/a.ts'; all.Three; all.four;")
  ];
  assert.deepEqual(unused(files, importsOf), ['src/a.ts two', 'src/a.ts Three']);
});
