// Rules about the code itself that a type check cannot see.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { providers } from '../src/providers/registry.ts';

const root = path.join(import.meta.dirname, '..');
async function sources(folder: string): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, folder), { recursive: true });
  return entries
    .filter(name => name.endsWith('.ts'))
    .map(name => path.join(folder, name).split(path.sep).join('/'))
    .sort();
}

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

test('only src/providers knows the providers by name, so a new one needs no change anywhere else', async () => {
  const files = (await sources('src')).filter(file => !file.startsWith('src/providers/') && !elsewhere.includes(file));
  assert.ok(files.length > 30);
  for (const file of files) assert.deepEqual(named(await fs.readFile(path.join(root, file), 'utf8')), [], file);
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
test('every shared component of the page is in the catalogue', async () => {
  const parts = await Promise.all((await sources('public/parts')).map(file => fs.readFile(path.join(root, file), 'utf8')));
  const components = parts
    .flatMap(text => [...text.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map(([, name]) => name))
    .filter(name => !behind.includes(name));
  const missing = (catalogue: string) => components.filter(name => !new RegExp(`\\b${name}\\(`).test(catalogue));
  assert.ok(components.length > 15);
  assert.deepEqual(missing(await fs.readFile(path.join(root, 'scripts/catalogue/catalogue.ts'), 'utf8')), []);
  assert.ok(missing('button()').includes('chooser')); // The check itself notices a missing one.
});
