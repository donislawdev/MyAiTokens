// Reviews that run at the provider in the background at half price.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ProviderError } from '../src/providers/errors.ts';
import { appFixture } from './support/app.ts';

test('a batch review is submitted, survives until the provider has finished, and then adds one report and settles at half price', async t => {
  const created: any[] = [];
  let ended = false, results: any[] = [];
  const app = await appFixture(t, {
    batches: { create: async requests => { created.push(requests); return 'msgbatch_abc'; }, status: async () => ({ ended }), results: async () => results } });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha text'); await fs.writeFile(path.join(app.root, 'b.txt'), 'beta text'); await fs.writeFile(path.join(app.root, 'c.md'), 'not included');
  const submit = body => app.request(`/api/sessions/${session.id}/batch`, body);
  assert.equal((await submit({ instruction: '', scope: 'filter', filter: '.txt' })).status, 400);
  assert.equal((await submit({ instruction: 'Check it', scope: 'filter', filter: 'x' })).status, 400);
  assert.equal((await submit({ instruction: 'Check it', scope: 'nonsense' })).status, 400);
  const response = await submit({ instruction: 'Check it', scope: 'filter', filter: '.txt' });
  assert.equal(response.status, 201); assert.equal((await response.json()).files, 2);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].map(request => request.id), ['f0', 'f1']);
  assert.match(created[0][0].request.messages[0].content[0].text, /Check it[\s\S]*a\.txt[\s\S]*alpha text/);
  assert.ok(created[0][0].request.maxTokens <= 8000); assert.ok(!('tools' in created[0][0].request));
  // The allowance is reserved right away, and nothing has been added to the conversation yet.
  const reserved = app.store.ledger(session.id)[0];
  assert.equal(reserved.estimated, 1); assert.ok(reserved.cost > 0);
  assert.equal(app.store.messages(session.id).length, 0);
  const waiting = await (await app.request(`/api/sessions/${session.id}/batches`)).json();
  assert.equal(waiting.batches[0].status, 'in_progress'); assert.deepEqual(waiting.finished, []);
  // The provider finishes: one file was reviewed, one failed.
  ended = true;
  results = [{ id: 'f0', result: { content: [{ type: 'text', text: 'Looks fine.' }], usage: { input_tokens: 1000, output_tokens: 200 }, stop_reason: 'end_turn' } }, { id: 'f1', failure: 'expired' }];
  assert.deepEqual((await app.pollBatches()).length, 1);
  const messages = app.store.messages(session.id);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content[0].text, /## a\.txt\s+Looks fine\./); assert.match(messages[1].content[0].text, /## b\.txt\s+No review: expired/);
  const settled = app.store.ledger(session.id)[0];
  assert.equal(settled.estimated, 0); assert.ok(Math.abs(settled.cost - 0.002) < 1e-9); assert.match(settled.note, /half price/);
  // It is not read twice.
  assert.deepEqual(await app.pollBatches(), []); assert.equal(app.store.messages(session.id).length, 2);
});

test('a batch that the provider refuses costs nothing, and the changed files need a Git project', async t => {
  const app = await appFixture(t, { batches: { create: async () => { throw new ProviderError('Anthropic: invalid request [400]', { kind: 'request', status: 400 }); } } });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha');
  assert.equal((await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'changed' })).status, 400);
  assert.equal((await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'filter', filter: '.txt' })).status, 400);
  const row = app.store.ledger(session.id)[0];
  assert.equal(row.cost, 0); assert.match(row.note, /not created/);
  assert.equal(app.store.batches(session.id).length, 0);
});

test('a whole-project batch is previewed first, skips lock files, and a large result becomes a digest while every review is kept', async t => {
  const created: any[] = [];
  let results: any[] = [];
  const app = await appFixture(t, { batches: { create: async requests => { created.push(requests); return 'msgbatch_big'; }, status: async () => ({ ended: true }), results: async () => results } });
  const session = await app.create('code');
  for (let index = 0; index < 40; index++) await fs.writeFile(path.join(app.root, `f${String(index).padStart(2, '0')}.js`), `export const n = ${index};`);
  await fs.writeFile(path.join(app.root, 'package-lock.json'), '{}'); await fs.writeFile(path.join(app.root, 'app.min.js'), 'x');
  const post = body => app.request(`/api/sessions/${session.id}/batch`, body);
  const preview = await (await post({ instruction: 'Check it', scope: 'all', preview: true })).json();
  assert.equal(preview.files, 40); assert.equal(preview.skipped, 1); assert.match(preview.skippedExamples[0].reason, /lock files/);
  assert.ok(preview.likely > 0 && preview.allowance >= preview.likely);
  // A preview sends nothing and reserves nothing.
  assert.equal(created.length, 0); assert.equal(app.store.ledger(session.id).length, 0);
  assert.equal((await post({ instruction: 'Check it', scope: 'all' })).status, 201);
  assert.equal(created[0].length, 40);
  assert.match(JSON.stringify(created[0][0].request.system), /SEVERITY: <critical\|high\|medium\|low\|none>/);
  const answer = text => ({ content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: 'end_turn' });
  results = Array.from({ length: 40 }, (_, index) => ({ id: `f${index}`, result: answer(index === 0 ? 'SEVERITY: critical \u2014 SQL injection\nDetails of the injection.' : index < 3 ? `SEVERITY: high \u2014 Race ${index}\nDetails ${index}.` : index < 10 ? `severity: LOW - minor ${index}` : 'SEVERITY: none \u2014 nothing to report') }));
  assert.equal((await app.pollBatches()).length, 1);
  const report = app.store.messages(session.id)[1].content[0].text;
  assert.match(report, /Findings: 1 critical, 2 high, 7 low, 30 none\./);
  assert.match(report, /### f00\.js\n\nSEVERITY: critical \u2014 SQL injection\nDetails of the injection\./);
  assert.match(report, /- f05\.js \u2014 low: minor 5/);
  assert.match(report, /## No findings\n\n30 files\./); assert.ok(!report.includes('f20.js'));
  assert.ok(report.length < 5000);
  // Every review is kept, and read_batch_report's reader returns them filtered and in pages.
  const batch = app.store.batches(session.id)[0];
  const entries = app.store.batchReport(batch.id, session.id);
  assert.equal(entries.length, 40); assert.equal(app.store.batchReport(batch.id, 'another-session'), null);
  const { readBatchReport, parseSeverity } = await import('../src/conversation/batch.ts');
  assert.deepEqual(parseSeverity('SEVERITY: High \u2014 Weak check\nrest'), { severity: 'high', summary: 'Weak check' });
  assert.deepEqual(parseSeverity('No rating here'), { severity: 'unrated', summary: '' });
  const serious = readBatchReport(entries, { severity: 'high' });
  assert.match(serious, /^## f00\.js \u2014 critical[\s\S]*## f01\.js \u2014 high[\s\S]*## f02\.js \u2014 high/); assert.ok(!serious.includes('f03.js'));
  const paged = readBatchReport(entries, { path: '.js', limit: 200 });
  assert.match(paged, /\[\d+ more reviews match\. Call again with offset 3\.\]$/);
  assert.match(readBatchReport(entries, { path: '.js', offset: 38 }), /^## f\d\d\.js \u2014 none[\s\S]*## f\d\d\.js \u2014 none/);
  assert.match(readBatchReport(entries, { path: 'nothing-like-this' }), /No reviews match \(40 reviews/);
});
