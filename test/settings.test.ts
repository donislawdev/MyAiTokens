// Settings are validated, and one setting never blocks another.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appFixture } from './support/app.ts';

test('new settings are validated', async t => {
  const app = await appFixture(t);
  assert.equal((await app.request('/api/settings', { maxRounds: 200 })).status, 200);
  assert.equal((await app.request('/api/settings', { maxRounds: 201 })).status, 400);
  for (const body of [{ autoApprove: 'yes' }, { webAccess: 'maybe' }, { webMaxUses: 0 }, { webMaxUses: 11 }, { webMaxUses: 2.5 }]) {
    assert.equal((await app.request('/api/settings', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await app.request('/api/settings', { autoApprove: 'edits', webAccess: 'ask', webMaxUses: 3 })).status, 200);
  const settings = (await (await app.request('/api/state')).json()).settings;
  assert.deepEqual([settings.autoApprove, settings.webAccess, settings.webMaxUses], ['edits', 'ask', 3]);
});

test('unrelated settings still save when the shared thinking level does not fit the default model', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await app.request(`/api/sessions/${session.id}`, { model: 'claude-haiku-5-5' }, { method: 'PATCH' });
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'off', sessionId: session.id })).status, 200);
  // The default model (Sonnet 5.5) has no "off", but that must not block the approval mode, web access, or saved prompts.
  assert.equal((await app.request('/api/settings', { autoApprove: 'edits' })).status, 200);
  assert.equal((await app.request('/api/settings', { webAccess: 'ask' })).status, 200);
  assert.equal((await app.request('/api/settings', { templates: [{ name: 'a', text: 'b' }] })).status, 200);
  assert.equal(app.store.settings().thinkingLevel, 'off');
  assert.equal(app.store.settings().autoApprove, 'edits');
  // Choosing a level the default model lacks is still refused.
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'off' })).status, 400);
});

test('a rejected conversation change leaves the other changes unsaved', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  const patch = body => app.request(`/api/sessions/${session.id}`, body, { method: 'PATCH' });
  assert.equal((await patch({ title: 'Renamed', pinned: true, tags: ['ok'], model: 'bad model!' })).status, 400);
  const unchanged = app.store.conversations.get(session.id);
  assert.equal(unchanged.title, 'Untitled conversation');
  assert.equal(unchanged.pinned, 0);
  assert.deepEqual(unchanged.tags, []);
  assert.equal((await patch({ title: 'Renamed', pinned: true, tags: ['ok'] })).status, 200);
  assert.equal(app.store.conversations.get(session.id).title, 'Renamed');
});

test('new settings for templates, command timeout, and project instructions are validated', async t => {
  const app = await appFixture(t);
  assert.equal((await app.request('/api/settings', { commandTimeout: 1 })).status, 400);
  assert.equal((await app.request('/api/settings', { commandTimeout: 5000 })).status, 400);
  assert.equal((await app.request('/api/settings', { commandTimeout: 120 })).status, 200);
  assert.equal((await app.request('/api/settings', { projectInstructions: 'yes' })).status, 400);
  const saved = await app.request('/api/settings', { templates: [{ name: ' Review ', text: ' Please review this. ' }] });
  assert.deepEqual((await saved.json()).templates, [{ name: 'Review', text: 'Please review this.' }]);
  for (const templates of [
    [{ name: '', text: 'x' }],
    [{ name: 'x', text: '' }],
    [{ name: 'x' }],
    'nope',
    Array.from({ length: 31 }, () => ({ name: 'n', text: 't' }))
  ]) {
    assert.equal((await app.request('/api/settings', { templates })).status, 400, JSON.stringify(templates).slice(0, 40));
  }
  assert.equal(app.store.settings().commandTimeout, 120);
  // Rules cannot be written through the settings route.
  await app.request('/api/settings', { commandRules: { '/x': [{ executable: 'node', args: [] }] } });
  assert.deepEqual(app.store.settings().commandRules, {});
});
