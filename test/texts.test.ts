// The texts of the interface: each one is used, each one that is asked for exists, and they are written the same way.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { en } from '../public/texts/en.ts';

const folder = path.join(import.meta.dirname, '..', 'public');
const files = (await fs.readdir(folder, { recursive: true })).filter(name => name.endsWith('.ts') && path.basename(name) !== 'en.ts');
const code = (await Promise.all(files.map(name => fs.readFile(path.join(folder, name), 'utf8')))).join('\n');
const all: Record<string, string | { one: string; other: string }> = en;
const sentences = Object.entries(all).flatMap(([key, text]) =>
  typeof text === 'string'
    ? [[key, text]]
    : [
        [key, text.one],
        [key, text.other]
      ]
);

// A key is written out, or its beginning is and the rest comes from a value: t(`theme.${value}`).
function unused(keys: string[], source: string) {
  const written = new Set([...source.matchAll(/'([a-zA-Z]+(?:\.\w+)+)'/g)].map(([, key]) => key));
  const beginnings = [
    ...new Set([...source.matchAll(/`([a-zA-Z]+(?:\.[a-zA-Z]+)*\.)\$\{[^`]*\}((?:\.\w+)?)`/g)].map(([, start, end]) => `${start} ${end}`))
  ].map(pair => pair.split(' '));
  // The value is one word, or it is written out somewhere itself: 'chat.idea' for t(`starter.${key}.hint`).
  const fits = (value: string) => !value.includes('.') || written.has(value);
  return keys.filter(
    key =>
      !written.has(key) &&
      !beginnings.some(
        ([start, end]) => key.startsWith(start) && key.endsWith(end) && fits(key.slice(start.length, key.length - end.length))
      )
  );
}

test('no text is left over that the page never shows', () => {
  assert.ok(files.length > 40 && sentences.length > 700);
  assert.deepEqual(unused(Object.keys(all), code), []);
  // The check itself notices one.
  assert.deepEqual(
    unused(
      ['a.used', 'theme.dark', 'theme.about.dark', 'setting.x.hint', 'setting.x.label', 'a.old'],
      "t('a.used'); t(`theme.${value}`); t(`setting.${key}.hint`)"
    ),
    ['theme.about.dark', 'setting.x.label', 'a.old']
  );
});

// What our texts never contain: signs that look different on each keyboard, two spaces, a space at an end, and a gap nobody fills.
const wrong = (text: string) => /[\u2013\u2014\u2018\u2019\u201c\u201d\u2026;]| {2}|^\s|\s$|\{\s|\s\}|\{\}|undefined|\[object/.test(text);
test('the texts are written the same way everywhere', () => {
  assert.deepEqual(
    sentences.filter(([, text]) => !text || wrong(text)),
    []
  );
  for (const bad of ['One \u2013 two', 'One; two', 'It\u2019s', 'Two  spaces', 'End ', 'A {} gap']) assert.ok(wrong(bad), bad);
  // Both forms of a plural belong to a number, and the one for many always shows it.
  for (const [key, text] of Object.entries(all)) if (typeof text !== 'string') assert.match(text.other, /\{\w+\}/, key);
});
