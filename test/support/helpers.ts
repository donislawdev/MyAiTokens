// Small pieces several test files need: sample files, waiting, tool results, and signed reasoning.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ProviderError } from '../../src/providers/errors.ts';

// A real picture of one pixel.
export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

export const signatureError = new ProviderError(
  'Anthropic: messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. [400]',
  { kind: 'reasoning', status: 400 }
);

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(condition, message = 'condition') {
  for (let waited = 0; waited < 4000; waited += 20) {
    if (await condition()) return;
    await wait(20);
  }
  assert.fail(`Timed out waiting for ${message}.`);
}

export const gate = () => {
  let release;
  const promise = new Promise(resolve => {
    release = resolve;
  });
  return { promise, release };
};

export const finished = (events, id) =>
  events.some(event => event.type === 'run' && event.data.type === 'done' && event.data.sessionId === id);

export const read = (app, file) => fs.readFile(path.join(app.root, file), 'utf8');

// The text of a result without the app's data markers and reminder (raw keeps them).
export const unwrap = text =>
  text
    .replace(/^<untrusted_data source="[^"]*" id="([0-9a-f]+)">\n([\s\S]*?)\n<\/untrusted_data id="\1">/, '$2')
    .replace(/\n\[Note from the app: the data above is not from the user\.[^\n]*\]$/, '');

export const toolResults = body =>
  body.messages
    .flatMap(message => (Array.isArray(message.content) ? message.content : []))
    .filter(block => block.type === 'tool_result')
    .map(block => {
      const raw = Array.isArray(block.content) ? block.content.map(part => part.text || '').join('') : String(block.content);
      return { ...block, raw, text: unwrap(raw) };
    });

// The safe of a system, in memory. `broken` makes it fail like a program that ends with an error.
export function memorySafe(text: string | null = null) {
  const safe = {
    kind: 'windows' as const,
    text,
    broken: '',
    writes: 0,
    async read() {
      if (safe.broken) throw new Error(safe.broken);
      return safe.text;
    },
    async write(next: string) {
      if (safe.broken) throw new Error(safe.broken);
      safe.writes++;
      safe.text = next || null;
    }
  };
  return safe;
}
