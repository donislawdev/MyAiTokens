// Reviews that run at the provider in the background at half price.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ProviderError } from '../src/providers/errors.ts';
import { pollBatch } from '../src/conversation/batch.ts';
import { appFixture } from './support/app.ts';
import { until } from './support/helpers.ts';

test('a batch review is submitted, survives until the provider has finished, and then adds one report and settles at half price', async t => {
  const created: any[] = [];
  let ended = false;
  let results: any[] = [];
  const app = await appFixture(t, {
    batches: {
      create: async requests => {
        created.push(requests);
        return 'msgbatch_abc';
      },
      status: async () => ({ ended }),
      results: async () => results
    }
  });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha text');
  await fs.writeFile(path.join(app.root, 'b.txt'), 'beta text');
  await fs.writeFile(path.join(app.root, 'c.md'), 'not included');
  const submit = body => app.request(`/api/sessions/${session.id}/batch`, body);
  assert.equal((await submit({ instruction: '', scope: 'filter', filter: '.txt' })).status, 400);
  assert.equal((await submit({ instruction: 'Check it', scope: 'filter', filter: 'x' })).status, 400);
  assert.equal((await submit({ instruction: 'Check it', scope: 'nonsense' })).status, 400);
  const response = await submit({ instruction: 'Check it', scope: 'filter', filter: '.txt' });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).files, 2);
  assert.equal(created.length, 1);
  assert.deepEqual(
    created[0].map(request => request.id),
    ['f0', 'f1']
  );
  assert.match(created[0][0].request.messages[0].content[0].text, /Check it[\s\S]*a\.txt[\s\S]*alpha text/);
  assert.ok(created[0][0].request.maxTokens <= 8000);
  assert.ok(!('tools' in created[0][0].request));
  // The allowance is reserved right away, and nothing has been added to the conversation yet.
  const reserved = app.store.ledger(session.id)[0];
  assert.equal(reserved.estimated, 1);
  assert.ok(reserved.cost > 0);
  assert.equal(app.store.messages(session.id).length, 0);
  const waiting = await (await app.request(`/api/sessions/${session.id}/batches`)).json();
  assert.equal(waiting.batches[0].status, 'in_progress');
  assert.deepEqual(waiting.finished, []);
  // The provider finishes: one file was reviewed, one failed.
  ended = true;
  results = [
    {
      id: 'f0',
      result: {
        content: [{ type: 'text', text: 'Looks fine.' }],
        usage: { input_tokens: 1000, output_tokens: 200 },
        stop_reason: 'end_turn'
      }
    },
    { id: 'f1', failure: 'expired' }
  ];
  assert.deepEqual((await app.pollBatches()).length, 1);
  const messages = app.store.messages(session.id);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content[0].text, /## a\.txt\s+Looks fine\./);
  assert.match(messages[1].content[0].text, /## b\.txt\s+No review: expired/);
  const settled = app.store.ledger(session.id)[0];
  assert.equal(settled.estimated, 0);
  assert.ok(Math.abs(settled.cost - 0.002) < 1e-9);
  assert.match(settled.note, /half price/);
  // It is not read twice.
  assert.deepEqual(await app.pollBatches(), []);
  assert.equal(app.store.messages(session.id).length, 2);
});

test('a report is added once, whoever asks for it at the same time, and only when the conversation is free', async t => {
  let release = () => {};
  let asked = 0;
  const answer = [
    {
      id: 'f0',
      result: { content: [{ type: 'text', text: 'Fine.' }], usage: { input_tokens: 1000, output_tokens: 200 }, stop_reason: 'end_turn' }
    }
  ] as any[];
  const app = await appFixture(t, {
    batches: {
      create: async () => 'msgbatch_one',
      status: async () => ({ ended: true }),
      results: () =>
        new Promise(resolve => {
          asked++;
          release = () => resolve(answer);
        })
    }
  });
  const session = await app.create('code');
  const { store } = app;
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha');
  await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'filter', filter: '.txt' });
  // The page and the timer of the app ask at the same time, and share the answer.
  const both = [app.pollBatches(), app.pollBatches()];
  await until(() => asked, 'the question');
  release();
  assert.deepEqual(
    (await Promise.all(both)).map(done => done.length),
    [1, 1]
  );
  assert.equal(asked, 1);
  assert.equal(store.messages(session.id).length, 2);
  // Two checks that do not know of each other, such as two copies of the app with the same data.
  const [batch] = store.batches(session.id);
  store.updateBatch(batch.id, { status: 'in_progress' });
  const models: any = { batchState: async () => ({ ended: true }), batchResults: async () => answer };
  const states = await Promise.all([1, 2].map(() => pollBatch({ store: store as any, models, batch })));
  assert.deepEqual(states.map(({ status }) => status).sort(), ['deferred', 'ended']);
  assert.equal(store.messages(session.id).length, 4);
  // A task that starts while the results arrive: the report waits for its end.
  store.updateBatch(batch.id, { status: 'in_progress' });
  let working = false;
  const during = {
    ...models,
    batchResults: async () => {
      working = true;
      return answer;
    }
  };
  assert.equal((await pollBatch({ store: store as any, models: during, batch, busy: () => working })).status, 'deferred');
  assert.equal(store.messages(session.id).length, 4);
  // A crash in the middle leaves nothing behind that would be added again.
  const { updateBatch } = store;
  store.updateBatch = () => {
    throw new Error('The disk is full.');
  };
  const broken = pollBatch({
    store: Object.assign(Object.create(store), {
      updateBatch: (id: string, fields: any) => {
        if (fields.status) throw new Error('The disk is full.');
        return updateBatch.call(store, id, fields);
      }
    }),
    models,
    batch
  });
  await assert.rejects(broken, /disk is full/);
  store.updateBatch = updateBatch;
  assert.equal(store.messages(session.id).length, 4);
});

test('a deleted conversation leaves nothing of its batches but the price', async t => {
  let ended = false;
  const app = await appFixture(t, {
    batches: {
      create: async () => 'msgbatch_gone',
      status: async () => ({ ended }),
      results: async () =>
        [
          {
            id: 'f0',
            result: {
              content: [{ type: 'text', text: 'Fine.' }],
              usage: { input_tokens: 1000, output_tokens: 200 },
              stop_reason: 'end_turn'
            }
          }
        ] as any
    }
  });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha');
  const submit = () =>
    app.request(`/api/sessions/${session.id}/batch`, { instruction: 'A private question', scope: 'filter', filter: '.txt' });
  ended = true;
  await submit();
  await app.pollBatches();
  ended = false;
  await submit();
  assert.equal(app.store.batches().length, 2);
  await app.request(`/api/sessions/${session.id}`, undefined, { method: 'DELETE' });
  // The one that still runs will cost something, so the app keeps asking for it.
  assert.deepEqual(
    app.store.batches().map(({ status, instruction }) => [status, instruction]),
    [['in_progress', '']]
  );
  ended = true;
  await app.pollBatches();
  assert.deepEqual(app.store.batches(), []);
  assert.deepEqual(
    app.store.ledger().map(({ estimated, cost }) => [estimated, cost > 0]),
    [
      [0, true],
      [0, true]
    ]
  );
});

test('a batch that the provider refuses costs nothing, and the changed files need a Git project', async t => {
  const app = await appFixture(t, {
    batches: {
      create: async () => {
        throw new ProviderError('Anthropic: invalid request [400]', { kind: 'request', status: 400 });
      }
    }
  });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha');
  assert.equal((await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'changed' })).status, 400);
  assert.equal(
    (await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'filter', filter: '.txt' })).status,
    400
  );
  const row = app.store.ledger(session.id)[0];
  assert.equal(row.cost, 0);
  assert.match(row.note, /not created/);
  assert.equal(app.store.batches(session.id).length, 0);
});

test('a whole-project batch is previewed first, skips lock files, and a large result becomes a digest while every review is kept', async t => {
  const created: any[] = [];
  let results: any[] = [];
  const app = await appFixture(t, {
    batches: {
      create: async requests => {
        created.push(requests);
        return 'msgbatch_big';
      },
      status: async () => ({ ended: true }),
      results: async () => results
    }
  });
  const session = await app.create('code');
  for (let index = 0; index < 40; index++) {
    await fs.writeFile(path.join(app.root, `f${String(index).padStart(2, '0')}.js`), `export const n = ${index};`);
  }
  await fs.writeFile(path.join(app.root, 'package-lock.json'), '{}');
  await fs.writeFile(path.join(app.root, 'app.min.js'), 'x');
  const post = body => app.request(`/api/sessions/${session.id}/batch`, body);
  const preview = await (await post({ instruction: 'Check it', scope: 'all', preview: true })).json();
  assert.equal(preview.files, 40);
  assert.equal(preview.skipped, 1);
  assert.match(preview.skippedExamples[0].reason, /lock files/);
  assert.ok(preview.likely > 0 && preview.allowance >= preview.likely);
  // A preview sends nothing and reserves nothing.
  assert.equal(created.length, 0);
  assert.equal(app.store.ledger(session.id).length, 0);
  assert.equal((await post({ instruction: 'Check it', scope: 'all' })).status, 201);
  assert.equal(created[0].length, 40);
  assert.match(JSON.stringify(created[0][0].request.system), /SEVERITY: <critical\|high\|medium\|low\|none>/);
  const answer = text => ({ content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: 'end_turn' });
  const reviewOf = (index: number) => {
    if (index === 0) return 'SEVERITY: critical \u2014 SQL injection\nDetails of the injection.';
    if (index < 3) return `SEVERITY: high \u2014 Race ${index}\nDetails ${index}.`;
    return index < 10 ? `severity: LOW - minor ${index}` : 'SEVERITY: none \u2014 nothing to report';
  };
  results = Array.from({ length: 40 }, (_, index) => ({ id: `f${index}`, result: answer(reviewOf(index)) }));
  assert.equal((await app.pollBatches()).length, 1);
  const report = app.store.messages(session.id)[1].content[0].text;
  assert.match(report, /Findings: 1 critical, 2 high, 7 low, 30 none\./);
  assert.match(report, /### f00\.js\n\nSEVERITY: critical \u2014 SQL injection\nDetails of the injection\./);
  assert.match(report, /- f05\.js \u2014 low: minor 5/);
  assert.match(report, /## No findings\n\n30 files\./);
  assert.ok(!report.includes('f20.js'));
  assert.ok(report.length < 5000);
  // Every review is kept, and read_batch_report's reader returns them filtered and in pages.
  const batch = app.store.batches(session.id)[0];
  const entries = app.store.batchReport(batch.id, session.id);
  assert.equal(entries.length, 40);
  assert.equal(app.store.batchReport(batch.id, 'another-session'), null);
  const { readBatchReport, parseSeverity } = await import('../src/conversation/batch.ts');
  assert.deepEqual(parseSeverity('SEVERITY: High \u2014 Weak check\nrest'), { severity: 'high', summary: 'Weak check' });
  assert.deepEqual(parseSeverity('No rating here'), { severity: 'unrated', summary: '' });
  const serious = readBatchReport(entries, { severity: 'high' });
  assert.match(serious, /^## f00\.js \u2014 critical[\s\S]*## f01\.js \u2014 high[\s\S]*## f02\.js \u2014 high/);
  assert.ok(!serious.includes('f03.js'));
  const paged = readBatchReport(entries, { path: '.js', limit: 200 });
  assert.match(paged, /\[\d+ more reviews match\. Call again with offset 3\.\]$/);
  assert.match(readBatchReport(entries, { path: '.js', offset: 38 }), /^## f\d\d\.js \u2014 none[\s\S]*## f\d\d\.js \u2014 none/);
  assert.match(readBatchReport(entries, { path: 'nothing-like-this' }), /No reviews match \(40 reviews/);
});
