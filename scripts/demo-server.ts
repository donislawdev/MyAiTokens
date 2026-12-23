// Runs the app with sample conversations and simulated providers, for working on the interface.
// Nothing leaves this computer, no key is used, and the conversations of the user are never opened:
// everything lives in a temporary folder that is deleted when the server stops.
//
//   npm run demo        (PORT, default 3310)
//
// What you type decides what the simulated model does:
//   "refuse"  a safety refusal before any output        "refuse late"  a refusal in the middle of an answer with a tool call
//             (from the first model that is asked, so any other one answers)
//   "file"    proposes a new file (Code)                "command"      proposes a command (Code)
//   "ask"     asks you a question (Code)                "slow"         thinks for about twenty seconds
//   "unsafe"  writes HTML that must stay text
// Two providers have no key at first. Any key connects them, except one that begins with "wrong".
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { KeySafe } from '../src/data/key-safe.ts';
import { createApp } from '../src/server/app.ts';
import { listenAnywhere, readPort } from '../src/server/port.ts';
import { AnthropicClient } from '../src/providers/anthropic/client.ts';
import { anthropic } from '../src/providers/anthropic/index.ts';
import type { ModelRequest, ProviderClient, ProviderDefinition } from '../src/providers/contract.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { providers } from '../src/providers/registry.ts';
import { calculateCost, getPrice } from '../src/costs/pricing.ts';
import type { ContentBlock, StopReason } from '../src/types.ts';

const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'my-ai-tokens-demo-'));
process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch { /* Windows may still hold the database file. */ } });
const project = path.join(root, 'weather-cli');
await fs.mkdir(path.join(project, 'src'), { recursive: true });
await fs.mkdir(path.join(project, 'test'), { recursive: true });
const files = {
  'README.md': '# weather-cli\n\nPrints the forecast for a city.\n',
  'package.json': '{\n  "name": "weather-cli",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
  'src/forecast.js': 'export function summary(day) {\n  return `${day.name}: ${day.low} to ${day.high} C`;\n}\n',
  'src/index.js': 'import { summary } from "./forecast.js";\n\nconsole.log(summary({ name: "Mon", low: 3, high: 9 }));\n',
  'test/forecast.test.js': 'import test from "node:test";\n',
  'index.html': '<!doctype html>\n<title>Forecast</title>\n<h1>Forecast</h1>\n'
};
for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(project, name), text);

// With Git on this computer the project has one commit, so its tab has something to show.
const git = (...args: string[]) => spawnSync('git', ['-C', project, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore', windowsHide: true });
if (git('init', '--initial-branch=main').status === 0) { git('add', '.'); git('commit', '--message=First version'); }

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const levels = Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map(level => [level, { supported: true }]));
const models = anthropic.modelIds.map(id => ({ id, display_name: anthropic.describe(id).name, lifecycle: 'active', max_tokens: 128000, max_input_tokens: /haiku-4|opus-4-5/.test(id) ? 200000 : 1000000,
  ...(/-5-6$|fable-5/.test(id) ? { capabilities: { thinking: { supported: true, types: { adaptive: { supported: true }, enabled: { supported: false }, disabled: { supported: false } } }, effort: { supported: true, ...levels } } } : {}) }));

// The parts of one simulated answer, as the API would stream them.
const declinedBy = new Map<string, string>();
function script(body): { think: number; note?: string; blocks: any[]; stop: StopReason } {
  const { model } = body, last = body.messages.at(-1).content;
  const asked = last.filter(block => block.type === 'text').map(block => block.text).join(' ').toLowerCase();
  const tool = (name, input) => ({ type: 'tool_use', id: `toolu_${Date.now()}`, name, input });
  if (last.some(block => block.type === 'tool_result')) return { think: 180, blocks: [{ type: 'text', text: 'Done. The result is above.\n\n- The change is **small** and easy to undo.\n- Nothing else was touched.' }], stop: 'end_turn' };
  // The first model that is asked declines, and any other one answers.
  if (/refuse/.test(asked) && !declinedBy.has(asked)) declinedBy.set(asked, model);
  const declines = declinedBy.get(asked) === model;
  if (declines && /refuse late/.test(asked)) return { think: 60, blocks: [{ type: 'text', text: 'Let me start with the first step.' }, tool('create_file', { path: 'never-written.txt', content: 'x' })], stop: 'refusal' };
  if (declines) return { think: 0, blocks: [], stop: 'refusal' };
  if (/\bfile\b/.test(asked)) return { think: 240, note: 'I will add a small helper next to the forecast module.', blocks: [tool('create_file', { path: 'src/units.js', content: 'export const toFahrenheit = celsius => celsius * 9 / 5 + 32;\n' })], stop: 'tool_use' };
  if (/\bcommand\b/.test(asked)) return { think: 120, blocks: [tool('run_command', { executable: 'node', args: ['--test'], reason: 'Run the tests of the project.' })], stop: 'tool_use' };
  if (/\bask\b/.test(asked)) return { think: 120, blocks: [tool('ask_user', { question: 'Which unit should be the default?', options: ['Celsius', 'Fahrenheit', 'Decide by locale'] })], stop: 'tool_use' };
  if (/unsafe/.test(asked)) return { think: 0, blocks: [{ type: 'text', text: '<img src=x onerror="globalThis.hacked = true">\n\n<script>globalThis.hacked = true</script>\n\n[a link](javascript:globalThis.hacked=true)' }], stop: 'end_turn' };
  return { think: /slow/.test(asked) ? 9000 : 700, note: 'Compared two ways to structure the answer and kept the shorter one.', blocks: [{ type: 'text', text: 'Here is a short answer from the **simulated** API.\n\n```js\nconst units = ["C", "F"];\nconsole.log(units.join(", "));\n```\n\n1. No request left this computer.\n2. The costs shown here are not real.' }], stop: 'end_turn' };
}
async function* stream(body, signal) {
  const encoder = new TextEncoder();
  const event = data => encoder.encode(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  const { think, note, blocks, stop } = script(body);
  const usage = { input_tokens: 420, cache_creation_input_tokens: 900, cache_read_input_tokens: 14200, output_tokens: 1 };
  yield event({ type: 'message_start', message: { usage } });
  let index = 0, output = 0;
  if (think) {
    yield event({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    // Like Opus 5.6: only keepalive events with a token estimate while it thinks, and the summary when it is done.
    for (let done = 0; done < think; done += 220) { await pause(450); signal?.throwIfAborted(); output += Math.min(220, think - done); yield event({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: Math.min(220, think - done) } }); }
    if (note && body.thinking?.display === 'summarized') yield event({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: note } });
    yield event({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: `demo-${Date.now()}` } });
    yield event({ type: 'content_block_stop', index }); index++;
  }
  for (const block of blocks) {
    if (block.type === 'text') {
      yield event({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const part of block.text.match(/[\s\S]{1,14}/g)) { await pause(25); signal?.throwIfAborted(); output += 4; yield event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } }); }
    } else {
      yield event({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      yield event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      output += 60;
    }
    yield event({ type: 'content_block_stop', index }); index++;
  }
  yield event({ type: 'message_delta', delta: { stop_reason: stop, ...(stop === 'refusal' ? { stop_details: { type: 'refusal', category: 'cyber', explanation: 'This request was declined because it could enable cyber harm.' } } : {}) }, usage: { output_tokens: output, output_tokens_details: { thinking_tokens: think } } });
  yield event({ type: 'message_stop' });
}
const fetchImpl = async (url: string, { body, signal }: RequestInit) => {
  if (url.includes('/models')) return Response.json({ data: models, has_more: false });
  const request = JSON.parse(String(body));
  if (url.endsWith('/count_tokens')) return Response.json({ input_tokens: 15520 });
  return new Response(Readable.toWeb(Readable.from(stream(request, signal))) as ReadableStream, { headers: { 'content-type': 'text/event-stream' } });
};

// Claude is simulated above the way its API streams. The others follow the same script in the app's own words.
const simulated = (provider: ProviderDefinition): ProviderClient => ({
  models: async ({ key }) => {
    await pause(400);
    if (key.startsWith('wrong')) throw new ProviderError(`${provider.company}: The API key is not valid. [401]`, { kind: 'key', status: 401 });
    return provider.modelIds.map(id => provider.describe(id));
  },
  count: async () => ({ tokens: 15520, estimated: true }),
  message: async (request: ModelRequest, { signal }, handlers) => {
    const { think, note, blocks, stop } = script(request), native = (type: string) => ({ native: { provider: provider.id, item: { type, id: `demo_${Date.now()}` } } });
    const usage = { input_tokens: 1320, cache_read_input_tokens: 14200, output_tokens: think, output_tokens_details: { thinking_tokens: think } };
    handlers.usage?.({ ...usage, output_tokens: 1 });
    if (think) handlers.thinking?.('');
    for (let done = 0; done < think; done += 220) { await pause(450); signal?.throwIfAborted(); }
    if (think && note && request.showReasoning) handlers.thinking?.(note);
    for (const block of blocks) {
      if (block.type === 'tool_use') { handlers.toolCall?.(block.name, JSON.stringify(block.input).length); usage.output_tokens += 60; continue; }
      for (const part of block.text.match(/[\s\S]{1,14}/g)) { await pause(25); signal?.throwIfAborted(); usage.output_tokens += 4; handlers.text?.(part); }
    }
    handlers.usage?.(usage);
    return { content: [...(think ? [{ type: 'thinking' as const, thinking: request.showReasoning && note || '', ...native('reasoning') }] : []), ...blocks.map(block => ({ ...block, ...native('message') }))], usage, stop_reason: stop,
      ...(stop === 'refusal' ? { refusal: { explanation: 'This request was declined because of the usage policy.' } } : {}) };
  }
});
const clients = Object.fromEntries(providers.map(provider => [provider.id, provider === anthropic ? new AnthropicClient(fetchImpl) : simulated(provider)]));
const withKey = providers.filter(({ id }) => ['anthropic', 'openai', 'gemini'].includes(id));
const catalogue = '/scripts/catalogue';
// Keys are saved in the memory of the demo only, so it never touches the ones that this computer keeps for the real app.
let savedKeys: string | null = null;
const safe = (): KeySafe => ({ kind: 'windows', read: async () => savedKeys, write: async text => { await pause(200); savedKeys = text || null; } });
const app = createApp({ dataDir: path.join(root, 'data'), safe, environment: Object.fromEntries(withKey.map(({ environment }) => [environment.key, 'demo-key-never-sent'])), clients,
  // Both keep their place in the repository, so the catalogue finds the components of the app where the type check finds them.
  extraPages: { '/public': path.join(import.meta.dirname, '..', 'public'), [catalogue]: path.join(import.meta.dirname, 'catalogue') } });
const { store } = app;
await app.openSavedKeys();
const text = (value: string): ContentBlock[] => [{ type: 'text', text: value }];
const daysAgo = (days, minutes = 0) => new Date(Date.now() - days * 86400000 - minutes * 60000).toISOString();
function spend(session, model, days, tokens, estimated = false) {
  const id = store.recordUsage(session, model, tokens, calculateCost(tokens, getPrice(model)!), estimated);
  store.db.prepare('UPDATE usage SET created=? WHERE id=?').run(daysAgo(days), id);
}

const plan = store.createSession('chat'); store.title(plan.id, 'Name ideas for a certificate tool'); store.setTags(plan.id, ['naming', 'open-source']);
store.addMessage(plan.id, 'user', text('Suggest three names for a tool that checks TLS certificates.'), daysAgo(3, 30));
store.addMessage(plan.id, 'assistant', text('| Name | Why it fits |\n| --- | --- |\n| **Chainlight** | It shows the whole chain |\n| **Trustmap** | It maps who trusts whom |\n| **Certsight** | Short and easy to say |\n\n> Check that the package name is free before you decide.'), daysAgo(3, 29));
const regex = store.createSession('chat'); store.title(regex.id, 'Explain a regular expression'); store.setPinned(regex.id, true);
store.addMessage(regex.id, 'user', text('What does ^\\d{2}-\\d{3}$ match?'), daysAgo(1, 10));
store.addMessage(regex.id, 'assistant', text('It matches a Polish postal code such as `00-950`: two digits, a hyphen, and three digits, with nothing before or after.'), daysAgo(1, 9));

const code = store.createSession('code', project); store.title(code.id, 'Show wind speed in the forecast'); store.setModel(code.id, 'claude-opus-5-6');
const at = minutes => daysAgo(0, 40 - minutes);
store.addMessage(code.id, 'user', text('Add the wind speed to the daily summary and cover it with a test.'), at(0));
store.addMessage(code.id, 'assistant', [{ type: 'thinking', thinking: 'The summary lives in one small function, so the change is one line plus a test. I should check who calls it first.', signature: 'demo-1' },
  { type: 'text', text: 'I will read the summary first, then change it and add a test.' },
  { type: 'tool_use', id: 'demo-plan', name: 'update_plan', input: { steps: [{ text: 'Read the summary function and its callers', status: 'done' }, { text: 'Add the wind speed', status: 'done' }, { text: 'Add a test and run it', status: 'in_progress' }] } }], at(1));
store.addMessage(code.id, 'user', [{ type: 'tool_result', tool_use_id: 'demo-plan', content: 'Plan shown to the user: 2 of 3 steps done.' }], at(2));
const before = files['src/forecast.js'], after = before.replace('} C`', '} C, wind ${day.wind} km/h`');
await fs.writeFile(path.join(project, 'src/forecast.js'), after);
await fs.writeFile(path.join(project, 'src/wind.js'), 'export const calm = wind => wind < 5;\n');
const edit = store.action(code.id, 'file', { path: 'src/forecast.js', repo: project, before, after });
store.actionStatus(edit.id, 'completed', 'Saved src/forecast.js.'); store.db.prepare('UPDATE actions SET created=? WHERE id=?').run(at(3), edit.id);
const run = store.action(code.id, 'command', { executable: 'node', args: ['--test'], reason: 'Run the tests.', repo: project });
store.actionStatus(run.id, 'completed', JSON.stringify({ code: 0, output: '✔ summary includes the wind speed (1.2ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n' })); store.db.prepare('UPDATE actions SET created=? WHERE id=?').run(at(4), run.id);
store.addMessage(code.id, 'assistant', text('The daily summary now ends with the wind speed, for example `Mon: 3 to 9 C, wind 14 km/h`.\n\n```js\nreturn `${day.name}: ${day.low} to ${day.high} C, wind ${day.wind} km/h`;\n```\n\n**What to know**\n\n- Days without a `wind` value print `undefined`. I left that alone because every caller sets it.\n- The new test passes.'), at(5));

for (const [index, days] of [0, 0, 1, 1, 2, 3, 5, 6, 8, 11, 12, 15, 19, 21, 26].entries()) {
  const target = [code, plan, regex][index % 3];
  spend(target.id, ['claude-opus-5-6', 'openai:gpt-6.2-sol', 'gemini:gemini-helium'][index % 3], days,
    { input_tokens: 9000 + index * 1700, cache_creation_input_tokens: 12000, cache_read_input_tokens: 90000 + index * 4000, output_tokens: 14000 + index * 2100 }, index === 7);
}
store.saveSettings({ ...store.settings(), budget: 40, dailyLimit: 5, monthlyLimit: 25, templates: [{ name: 'Changelog entry', text: 'Write a changelog entry for this change.' }] });

await app.loadModels();
// PORT=0 takes any free port, for the checks that start a demo of their own.
const port = process.env.PORT === '0' ? await listenAnywhere(app.server) : readPort(process.env.PORT, 3310), address = `http://127.0.0.1:${port}`;
if (!app.server.listening) { app.server.listen(port, '127.0.0.1'); await once(app.server, 'listening'); }
console.log(`Demo with sample data at ${address} (simulated providers, nothing is sent).\nEvery component in every state: ${address}${catalogue}/`);
process.send?.({ address, project });
const stop = async () => { await app.stop(); app.server.close(() => { store.close(); process.exit(0); }); app.server.closeAllConnections(); };
for (const signal of ['SIGINT', 'SIGTERM', 'disconnect']) process.on(signal, stop);
