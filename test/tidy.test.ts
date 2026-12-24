// Habits that keep the code readable for the next person, checked in every file: each of them is easy to keep and tiresome to bring back.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCallExpression,
  isCatchClause,
  isIdentifier,
  isPropertyAccessExpression,
  isStringLiteral,
  isTemplateLiteralToken,
  SyntaxKind,
  type Node
} from 'typescript/ast';
import { code, commentsOf, files, lineAt, parse, read, visit, type Code } from './support/code.ts';

interface Rule {
  name: string;
  // Files it does not count for. Each one has a reason next to it.
  except?: RegExp;
  wrong: (node: Node, file: Code) => boolean;
}
const isCallOf = (node: Node, object: RegExp, name: RegExp) =>
  isPropertyAccessExpression(node) && isIdentifier(node.expression) && object.test(node.expression.text) && name.test(node.name.text);
// The signs between U+2010 and U+2015 look like a hyphen. Nobody can type them or search for them, and some systems show a box instead.
const longDash = /[\u2010-\u2015]/;
const rules: Rule[] = [
  {
    // What went wrong and why nothing is done about it. Without a word, the next person cannot tell a decision from a mistake.
    name: 'an error that is caught and forgotten without a reason',
    wrong: (node, { text }) =>
      isCatchClause(node) && !node.block.statements.length && !/\/[/*]/.test(text.slice(node.block.getStart(), node.block.end))
  },
  {
    // An answer of a provider can have any form until it was checked. The tests read answers loosely, and a missing field fails them.
    name: 'a value without a type',
    except: /^(src\/providers|test|scripts)\//,
    wrong: node => node.kind === SyntaxKind.AnyKeyword
  },
  {
    // The program says something when it starts and stops, on a phone to the app around it. Everything else belongs on the page, where the person is looking.
    name: 'a message on the console',
    except: /^((src\/server\/phone|server)\.ts$|(test|scripts|packaging|\.github)\/)/,
    wrong: node => isCallOf(node, /^console$/, /./)
  },
  { name: 'a stop for the debugger', wrong: node => node.kind === SyntaxKind.DebuggerStatement },
  {
    name: 'code that is made from text while the program runs',
    wrong: node =>
      (isCallExpression(node) || node.kind === SyntaxKind.NewExpression) &&
      /^(eval|Function)$/.test((node as { expression?: { text?: string } }).expression?.text ?? '')
  },
  {
    // It would turn all the others off, and the run would still be green.
    name: 'a test that runs alone',
    wrong: node => isCallOf(node, /^(test|describe|it)$/, /^only$/)
  },
  {
    name: 'a long dash in a text',
    // They read what a model wrote, and models like these signs.
    except: /^test\//,
    wrong: node => (isStringLiteral(node) || isTemplateLiteralToken(node)) && longDash.test(node.text)
  }
];
const brokenIn = (file: Code) => {
  const found: string[] = [];
  const own = rules.filter(({ except }) => !except?.test(file.path));
  visit(file.tree, node => {
    for (const { name, wrong } of own) if (wrong(node, file)) found.push(`${file.path}:${lineAt(file, node.getStart(file.tree))} ${name}`);
  });
  return found;
};
test('the code keeps its habits', () => {
  assert.ok(code.length > 200);
  assert.deepEqual(code.flatMap(brokenIn), []);
  const bad = `try { a(); } catch {}
    let b: any;
    console.log(b);
    debugger;
    eval('1'); new Function('2');
    test.only('c', () => {});
    d('one \\u2014 two', \`three \\u2013 \${4}\`);`;
  const count = (path: string) => brokenIn(parse(path, bad)).length;
  assert.deepEqual([count('src/a.ts'), count('test/a.test.ts'), count('scripts/a.ts')], [9, 5, 7]);
  assert.deepEqual(brokenIn(parse('src/a.ts', 'try { a(); } catch {\n  // It is gone already.\n}\nmodel.only(); con.log(anything);')), []);
});

// What a comment or a document is not written like. Code in backticks is not a sentence.
const sentences: [string, RegExp][] = [
  ['a long dash', longDash],
  ['a semicolon, where two sentences are easier to read', /;(\s|$)/m],
  // The comments are read by people from everywhere.
  ['words that are not English', /(?<!")[ąćęłńśźż](?!")|\b(jest|oraz|dla|tylko|przez|nie|albo|gdy|się|który|bez)\b/i],
  ['something left for later, which belongs into an issue', /\b(TODO|FIXME|XXX|HACK)\b/],
  ['a way around a check', /@ts-(ignore|expect-error|nocheck)|eslint-disable|prettier-ignore|NOSONAR/]
];
const problemsOf = (text: string) => {
  const prose = text.replace(/`[^`\n]*`/g, '');
  return sentences.flatMap(([name, pattern]) => (pattern.test(prose) ? [name] : []));
};
const withoutCode = (markdown: string) => markdown.replace(/^```[^]*?^```/gm, part => part.replace(/[^\n]/g, ''));
test('comments and documents are plain English sentences', () => {
  const comments = code.flatMap(file => commentsOf(file).map(({ text, line }) => [`${file.path}:${line}`, text]));
  const documents = files
    .filter(file => file.endsWith('.md'))
    .flatMap(file =>
      withoutCode(read(file))
        .split('\n')
        .map((text, index) => [`${file}:${index + 1}`, text])
    );
  assert.ok(comments.length > 1500 && documents.length > 300, `${comments.length} comments, ${documents.length} lines`);
  assert.deepEqual(
    [...comments, ...documents].flatMap(([place, text]) => problemsOf(text).map(problem => `${place} ${problem}`)),
    []
  );
  for (const bad of ['One \u2013 two', 'One; two', 'To jest plik', 'TODO: later', '@ts-ignore'])
    assert.equal(problemsOf(bad).length, 1, bad);
  assert.deepEqual(problemsOf('The letter "ż", the line `a(); b();`, and a range 1-2.'), []);
  assert.equal(withoutCode('a\n```\nb;\n```\nc'), 'a\n\n\n\nc');
});
