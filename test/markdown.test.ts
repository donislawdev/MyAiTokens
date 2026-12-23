import test from 'node:test';
import assert from 'node:assert/strict';
import * as markdown from '../public/logic/markdown.ts';
import { loosely } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';

const { parseMarkdown, parseInline, safeUrl } = loosely(markdown);

const types = text => parseMarkdown(text).map(block => block.type);
const plain = nodes => nodes.map(node => node.text).join('');

test('inline markup covers code, bold, italic, strikethrough, and links', () => {
  assert.deepEqual(parseInline('a **b** `c` *d* ~~e~~ f'), [
    { type: 'text', text: 'a ' },
    { type: 'strong', text: 'b' },
    { type: 'text', text: ' ' },
    { type: 'code', text: 'c' },
    { type: 'text', text: ' ' },
    { type: 'em', text: 'd' },
    { type: 'text', text: ' ' },
    { type: 'del', text: 'e' },
    { type: 'text', text: ' f' }
  ]);
  assert.deepEqual(parseInline('see [the docs](https://example.com/a?b=1) now'), [
    { type: 'text', text: 'see ' },
    { type: 'link', text: 'the docs', href: 'https://example.com/a?b=1' },
    { type: 'text', text: ' now' }
  ]);
  assert.deepEqual(parseInline('`a * b *`'), [{ type: 'code', text: 'a * b *' }]);
});

test('inline markup leaves globs, math, and identifiers alone', () => {
  for (const text of ['files like *.js and *.ts', '2 * 3 * 4', 'snake_case_name and __init__', '**unclosed bold', 'a ~~ b']) {
    assert.deepEqual(parseInline(text), [{ type: 'text', text }], text);
  }
  assert.deepEqual(
    parseInline('snake_case and _real_ emphasis').map(node => node.type),
    ['text', 'em', 'text']
  );
});

test('only http and https links are rendered as links, and HTML stays literal text', () => {
  for (const text of [
    '[x](javascript:alert(1))',
    '[x](data:text/html;base64,AAAA)',
    '[x](//evil.example)',
    '[x](ftp://example.com/file)',
    '[x](vbscript:run)'
  ]) {
    const nodes = parseInline(text);
    assert.ok(
      nodes.every(node => node.type === 'text'),
      text
    );
    assert.equal(plain(nodes), text);
  }
  assert.equal(safeUrl('HTTP://Example.com'), 'http://example.com/');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('not a url'), null);
  const html = '<img src=x onerror=alert(1)> <script>alert(1)</script> **b**';
  const nodes = parseInline(html);
  assert.equal(nodes[0].type, 'text');
  assert.equal(nodes[0].text, '<img src=x onerror=alert(1)> <script>alert(1)</script> ');
  assert.ok(nodes.every(node => ['text', 'strong'].includes(node.type)));
  assert.deepEqual(types('<div>raw</div>\n\n<script>x</script>'), ['paragraph', 'paragraph']);
});

test('headings, paragraphs, rules, and quotes are separate blocks', () => {
  assert.deepEqual(types('# T\n\nSome text\nsecond line\n\n- a\n- b\n\n---\n\n> quote'), ['heading', 'paragraph', 'list', 'rule', 'quote']);
  const [heading] = parseMarkdown('### Hi there');
  assert.equal(heading.level, 3);
  assert.equal(plain(heading.children), 'Hi there');
  assert.deepEqual(types('#hashtag'), ['paragraph']);
  assert.equal(parseMarkdown('one\ntwo')[0].lines.length, 2);
  for (const text of ['***', '___', '- - -', '----']) assert.deepEqual(types(text), ['rule'], text);
  const [quote, after] = parseMarkdown('> a\n> b\n\ntext');
  assert.equal(quote.type, 'quote');
  assert.equal(quote.blocks[0].lines.length, 2);
  assert.equal(after.type, 'paragraph');
});

test('lists keep their numbering, nesting, and loose items', () => {
  const [ordered] = parseMarkdown('3. three\n4. four\n5. five');
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3);
  assert.equal(ordered.items.length, 3);
  const [outer] = parseMarkdown('- parent\n  - child one\n  - child two\n- sibling');
  assert.equal(outer.items.length, 2);
  assert.equal(outer.items[0].blocks[0].type, 'list');
  assert.equal(outer.items[0].blocks[0].items.length, 2);
  const [mixed] = parseMarkdown('1. first\n   - sub\n2. second');
  assert.equal(mixed.items.length, 2);
  assert.equal(mixed.items[0].blocks[0].items.length, 1);
  assert.equal(parseMarkdown('- a\n\n- b')[0].items.length, 2);
  assert.equal(parseMarkdown('- one\ncontinued')[0].items[0].lines.length, 2);
  assert.deepEqual(types('- a\n1. b'), ['list', 'list']);
});

test('a list may follow a line of text, but a stray number does not start one', () => {
  assert.deepEqual(types('Options:\n- a\n- b'), ['paragraph', 'list']);
  assert.deepEqual(types('Steps:\n1. a\n2. b'), ['paragraph', 'list']);
  assert.deepEqual(types('It was in 2024.\n2. not a list'), ['paragraph']);
});

test('tables keep alignment and pad short rows', () => {
  const [table, after] = parseMarkdown('| Name | Qty |\n|:--|--:|\n| apple | 3 |\n| pear |\n\nafter');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.align, ['left', 'right']);
  assert.equal(table.header.length, 2);
  assert.equal(plain(table.header[0]), 'Name');
  assert.equal(table.rows.length, 2);
  assert.equal(plain(table.rows[0][1]), '3');
  assert.deepEqual(table.rows[1][1], []);
  assert.equal(after.type, 'paragraph');
  assert.deepEqual(types('a | b\nc | d'), ['paragraph']);
  assert.equal(parseMarkdown('x | y\n--- | ---\n1 | 2')[0].type, 'table');
  assert.equal(plain(parseMarkdown('| a \\| b | c |\n|---|---|\n| 1 | 2 |')[0].header[0]), 'a | b');
});

test('fenced code keeps its text, including a fence that is still streaming', () => {
  const [code, after] = parseMarkdown('```js\nconst a = 1;\n```\ntext');
  assert.deepEqual(code, { type: 'code', lang: 'js', code: 'const a = 1;\n' });
  assert.equal(after.type, 'paragraph');
  assert.deepEqual(parseMarkdown('```py\nprint(1)'), [{ type: 'code', lang: 'py', code: 'print(1)' }]);
  assert.deepEqual(types('before\n\n```\n# not a heading\n- not a list\n```\n\nafter'), ['paragraph', 'code', 'paragraph']);
});

test('Windows line endings and odd input never throw or hang', () => {
  assert.deepEqual(types('a\r\n\r\nb'), ['paragraph', 'paragraph']);
  assert.deepEqual(parseMarkdown(''), []);
  const started = Date.now();
  for (const text of [
    '>'.repeat(5000) + ' x',
    '['.repeat(20000),
    '*a '.repeat(10000),
    '_a '.repeat(10000),
    '`a'.repeat(10000),
    '- a\n'.repeat(5000),
    '  - a\n'.repeat(2000),
    '| a '.repeat(500) + '\n' + '|-'.repeat(500)
  ]) {
    assert.ok(Array.isArray(parseMarkdown(text)));
  }
  assert.ok(Date.now() - started < 5000, 'parsing stays fast on hostile input');
  let deep = '- a';
  for (let level = 1; level < 30; level++) deep += `\n${'  '.repeat(level)}- a`;
  assert.ok(Array.isArray(parseMarkdown(deep)));
});

test('three backticks inside a sentence are not the start of a code block, and a longer fence can hold a shorter one', () => {
  assert.deepEqual(types('Use ```npm test``` here\nnext line'), ['paragraph']);
  assert.deepEqual(types('```npm test```\n\n**after**'), ['paragraph', 'paragraph']);
  assert.deepEqual(parseMarkdown('````md\n```js\nx\n```\n````\nafter')[0], { type: 'code', lang: 'md', code: '```js\nx\n```\n' });
  assert.deepEqual(parseMarkdown('~~~\n```\n~~~')[0], { type: 'code', lang: '', code: '```\n' });
  // Tabs in code stay tabs, and code in a list belongs to its item even when it starts further left.
  const [list, after] = parseMarkdown('1. Run:\n   ```make\n   all:\n   \tgcc\nleft\n\n\n   end\n   ```\n2. Next\n\nafter');
  assert.deepEqual(list.items[0].blocks, [{ type: 'code', lang: 'make', code: 'all:\n\tgcc\nleft\n\n\nend\n' }]);
  assert.equal(list.items.length, 2);
  assert.equal(after.type, 'paragraph');
});

test('a table row with more cells than the header keeps all of them', () => {
  assert.deepEqual(parseMarkdown('|a|b|\n|-|-|\n|1|2|3|')[0].rows[0].map(plain), ['1', '2 | 3']);
});

// Everything the parser found, as one text.
const inlineText = nodes => nodes.map(node => node.text + (node.href ? ` ${node.href}` : '')).join('');
const allText = blocks =>
  blocks
    .map(block =>
      block.type === 'code'
        ? `${block.lang} ${block.code}`
        : block.type === 'heading'
          ? inlineText(block.children)
          : block.type === 'paragraph'
            ? block.lines.map(inlineText).join('\n')
            : block.type === 'quote'
              ? allText(block.blocks)
              : block.type === 'table'
                ? [block.header, ...block.rows].map(row => row.map(inlineText).join(' ')).join('\n')
                : block.type === 'list'
                  ? block.items.map(item => `${item.lines.map(inlineText).join('\n')}\n${allText(item.blocks)}`).join('\n')
                  : ''
    )
    .join('\n');
const marks = [
  '# ',
  '- ',
  '* ',
  '1. ',
  '> ',
  '```',
  '```js\n',
  '````',
  '~~~',
  '`',
  '**',
  '*',
  '_',
  '~~',
  '|',
  '|-|-|\n',
  '---',
  '[',
  '](',
  ')',
  'https://a.example/',
  'javascript:',
  '\\|',
  '\n',
  '\n',
  '\n\n',
  '\r\n',
  ' ',
  '  ',
  '    ',
  '\t',
  '<b>',
  ':',
  '-',
  '\u2028'
];

test('no word of an answer is ever lost, whatever marks surround it', async () => {
  const check = (parse: (text: string) => any) =>
    fuzz((random: Random) => {
      let text = '';
      const words: string[] = [];
      for (let count = random.between(1, 60); count > 0; count--) {
        if (random.between(0, 2)) text += random.pick(marks);
        else {
          words.push(`w${words.length}w`);
          text += words.at(-1);
        }
      }
      // Also while the answer is still arriving.
      for (const part of [text, text.slice(0, random.between(0, text.length))]) {
        const shown = allText(parse(part));
        for (const word of words) {
          if (part.includes(word)) assert.ok(shown.includes(word), `${word} is missing from ${JSON.stringify(part)}`);
        }
        assert.doesNotMatch(shown, /(^|[^(:\w])undefined/);
      }
    }, 400);
  await check(parseMarkdown);
  // The same check notices a parser that drops the last line of a list or table.
  await assert.rejects(
    check(text => parseMarkdown(text.replace(/\n[^\n]*$/, ''))),
    /is missing from/
  );
});

test('code arrives character for character, wherever it stands', () =>
  fuzz(random => {
    const line = () =>
      Array.from({ length: random.between(0, 6) }, () =>
        random.pick(['\t', '  ', 'x', '`', '``', '```', '# ', '- ', '> ', '|', '*', '&lt;', '\\', 'ą'])
      )
        .join('')
        .replace(/[ \t]+$/, '');
    const code = Array.from({ length: random.between(1, 8) }, line).join('\n');
    // Like a model does: a fence longer than any run of backticks in the code.
    const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(([run]) => run.length + 1)));
    const block = `${fence}js\n${code}\n${fence}`;
    const expected = { type: 'code', lang: 'js', code: `${code}\n` };
    assert.deepEqual(parseMarkdown(`Before:\n${block}\nafter`)[1], expected);
    assert.deepEqual(
      parseMarkdown(
        `- item\n${block
          .split('\n')
          .map(text => `  ${text}`)
          .join('\n')}\n- next`
      )[0].items[0].blocks,
      [expected]
    );
    assert.deepEqual(
      parseMarkdown(
        block
          .split('\n')
          .map(text => `> ${text}`)
          .join('\n')
      )[0].blocks,
      [expected]
    );
  }));

test('no line is slow to read, however long and repetitive it is', () =>
  fuzz(random => {
    const some = () => Array.from({ length: random.between(1, 3) }, () => random.pick([...marks, 'a', '\\'])).join('');
    const text = some() + some().repeat(8000) + some();
    const started = performance.now();
    parseMarkdown(text);
    const took = performance.now() - started;
    assert.ok(took < 1000, `${Math.round(took)} ms for ${JSON.stringify(text.slice(0, 40))}… (${text.length} characters)`);
  }, 150));
