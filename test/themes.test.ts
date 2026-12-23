// The themes: each has every colour, text stays readable on every surface, and no rule outside the two files of values brings its own.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { themes } from '../public/core/theme.ts';

const folder = path.join(import.meta.dirname, '..', 'public', 'styles');
const read = (name: string) => fs.readFile(path.join(folder, name), 'utf8');
const plain = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

type Colours = Record<string, string>;
function parseThemes(css: string): Record<string, Colours> {
  return Object.fromEntries(
    [...plain(css).matchAll(/\[data-theme="([a-z]+)"\]\s*\{([^}]*)\}/g)].map(([, name, body]) => [
      name,
      Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6,8})\s*;/g)].map(([, key, value]) => [key, value]))
    ])
  );
}
function luminance(colour: string) {
  const [red, green, blue] = [1, 3, 5]
    .map(at => parseInt(colour.slice(at, at + 2), 16) / 255)
    .map(part => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
const contrast = (one: string, other: string) => {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

const levels = ['bg', 'surface', 'raised'];
// What stands on what. 4.5 for text, 3 for the edge of a control and for the mark of the keyboard focus (WCAG 2.2, 1.4.3 and 1.4.11).
const pairs: [number, string[], string[]][] = [
  [4.5, ['text', 'soft'], [...levels, 'hover', 'tint']],
  [4.5, ['faint'], levels],
  [4.5, ['link'], [...levels, 'hover', 'tint']],
  [4.5, ['on-accent'], ['accent', 'accent-hover']],
  [4.5, ['good', 'warn', 'bad'], levels],
  [4.5, ['good', 'text'], ['good-tint']],
  [4.5, ['warn', 'text'], ['warn-tint']],
  [4.5, ['bad', 'text'], ['bad-tint']],
  [4.5, ['bg'], ['bad']],
  [3, ['edge', 'accent'], ['bg', 'surface', 'raised']],
  [3, ['focus'], [...levels, 'hover', 'tint']],
  [3, ['spent', 'unsure'], levels]
];
function problems(name: string, colours: Colours, expected: string[]): string[] {
  const missing = expected.filter(key => !colours[key]).map(key => `${name}: --${key} is missing`);
  if (missing.length) return missing;
  return pairs.flatMap(([least, fronts, backs]) =>
    fronts.flatMap(front =>
      backs.flatMap(back => {
        const ratio = contrast(colours[front], colours[back]);
        return ratio < least ? [`${name}: --${front} on --${back} is ${ratio.toFixed(2)}, needs ${least}`] : [];
      })
    )
  );
}

test('every theme has all colours, and they can be read on every surface', async () => {
  const found = parseThemes(await read('themes.css'));
  const expected = Object.keys(found.dark);
  assert.ok(expected.length > 20);
  assert.deepEqual(Object.keys(found), [...themes], 'the list of themes in core/theme.ts');
  assert.deepEqual(
    Object.entries(found).flatMap(([name, colours]) => problems(name, colours, expected)),
    []
  );
  // The check notices a colour that is missing and one that is too weak.
  const { focus, ...without } = found.dark;
  assert.match(problems('broken', without, expected).join(), /--focus is missing/);
  assert.match(problems('broken', { ...found.dark, faint: found.dark.line }, expected).join(), /--faint on --bg is 1\./);
});

// Sizes and colours written into a rule cannot be changed in one place. Conditions such as (width < 60rem) cannot use variables.
function written(css: string): string[] {
  return plain(css)
    .replace(/@(media|container)[^{]*\{/g, '')
    .split('\n')
    .flatMap(line => {
      const value = line.match(/#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch|color)a?\(|(?<![\w-])\d*\.?\d+(px|rem|em|ch|ms|s)\b/i);
      return value ? [`${value[0]} in "${line.trim().slice(0, 100)}"`] : [];
    });
}
test('rules take colours, sizes, and times from the variables', async () => {
  const files = (await fs.readdir(folder)).filter(name => name.endsWith('.css') && !['tokens.css', 'themes.css'].includes(name));
  assert.ok(files.length >= 3);
  for (const name of files) assert.deepEqual(written(await read(name)), [], name);
  assert.equal(
    written(
      '.card { padding: 12px; }\n.card { color: #fff; }\n.card { transition: opacity .2s; }\n@media (width < 60rem) { .card { padding: var(--s2); } }'
    ).length,
    3
  );
});
test('rules use only variables that exist', async () => {
  const defined = new Set(
    [...`${await read('tokens.css')}${await read('themes.css')}`.matchAll(/--([a-z0-9-]+):/g)].map(([, name]) => name)
  );
  const unknown = (css: string) =>
    [...plain(css).matchAll(/var\(--([a-z0-9-]+)/g)]
      .map(([, name]) => name)
      .filter(name => !defined.has(name) && !css.includes(`--${name}:`));
  for (const name of await fs.readdir(folder)) assert.deepEqual(unknown(await read(name)), [], name);
  assert.deepEqual(unknown('.card { color: var(--nothing); }'), ['nothing']);
});
