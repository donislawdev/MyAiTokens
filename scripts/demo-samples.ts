// What the demo shows when it starts: three conversations, a changed project, and a month of spending.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { calculateCost, getPrice } from '../src/costs/pricing.ts';
import type { Store } from '../src/data/store.ts';
import type { ContentBlock, Usage } from '../src/types.ts';

const text = (value: string): ContentBlock[] => [{ type: 'text', text: value }];
const daysAgo = (days, minutes = 0) => new Date(Date.now() - days * 86400000 - minutes * 60000).toISOString();
function spend(store: Store, session, model, days, { estimated = false, ...tokens }: Usage & { estimated?: boolean }) {
  const id = store.spending.record(session, model, tokens, calculateCost(tokens, getPrice(model)!), { estimated });
  store.db.prepare('UPDATE usage SET created=? WHERE id=?').run(daysAgo(days), id);
}

export async function addSamples(store: Store, project: string, files: Record<string, string>) {
  const plan = store.conversations.create('chat');
  store.conversations.rename(plan.id, 'Name ideas for a certificate tool');
  store.conversations.setTags(plan.id, ['naming', 'open-source']);
  store.messages.add(plan.id, 'user', text('Suggest three names for a tool that checks TLS certificates.'), daysAgo(3, 30));
  store.messages.add(
    plan.id,
    'assistant',
    text(
      '| Name | Why it fits |\n| --- | --- |\n| **Chainlight** | It shows the whole chain |\n| **Trustmap** | It maps who trusts whom |\n| **Certsight** | Short and easy to say |\n\n> Check that the package name is free before you decide.'
    ),
    daysAgo(3, 29)
  );
  const regex = store.conversations.create('chat');
  store.conversations.rename(regex.id, 'Explain a regular expression');
  store.conversations.setPinned(regex.id, true);
  store.messages.add(regex.id, 'user', text(String.raw`What does ^\d{2}-\d{3}$ match?`), daysAgo(1, 10));
  store.messages.add(
    regex.id,
    'assistant',
    text('It matches a Polish postal code such as `00-950`: two digits, a hyphen, and three digits, with nothing before or after.'),
    daysAgo(1, 9)
  );

  const code = store.conversations.create('code', project);
  store.conversations.rename(code.id, 'Show wind speed in the forecast');
  store.conversations.setModel(code.id, 'claude-opus-5-6');
  const at = minutes => daysAgo(0, 40 - minutes);
  store.messages.add(code.id, 'user', text('Add the wind speed to the daily summary and cover it with a test.'), at(0));
  store.messages.add(
    code.id,
    'assistant',
    [
      {
        type: 'thinking',
        thinking: 'The summary lives in one small function, so the change is one line plus a test. I should check who calls it first.',
        signature: 'demo-1'
      },
      { type: 'text', text: 'I will read the summary first, then change it and add a test.' },
      {
        type: 'tool_use',
        id: 'demo-plan',
        name: 'update_plan',
        input: {
          steps: [
            { text: 'Read the summary function and its callers', status: 'done' },
            { text: 'Add the wind speed', status: 'done' },
            { text: 'Add a test and run it', status: 'in_progress' }
          ]
        }
      }
    ],
    at(1)
  );
  store.messages.add(
    code.id,
    'user',
    [{ type: 'tool_result', tool_use_id: 'demo-plan', content: 'Plan shown to the user: 2 of 3 steps done.' }],
    at(2)
  );
  const before = files['src/forecast.js'];
  const after = before.replace('} C`', '} C, wind ${day.wind} km/h`');
  await fs.writeFile(path.join(project, 'src/forecast.js'), after);
  await fs.writeFile(path.join(project, 'src/wind.js'), 'export const calm = wind => wind < 5;\n');
  const edit = store.actions.add(code.id, 'file', { path: 'src/forecast.js', repo: project, before, after });
  store.actions.setStatus(edit.id, 'completed', 'Saved src/forecast.js.');
  store.db.prepare('UPDATE actions SET created=? WHERE id=?').run(at(3), edit.id);
  const run = store.actions.add(code.id, 'command', { executable: 'node', args: ['--test'], reason: 'Run the tests.', repo: project });
  store.actions.setStatus(
    run.id,
    'completed',
    JSON.stringify({ code: 0, output: '✔ summary includes the wind speed (1.2ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n' })
  );
  store.db.prepare('UPDATE actions SET created=? WHERE id=?').run(at(4), run.id);
  store.messages.add(
    code.id,
    'assistant',
    text(
      'The daily summary now ends with the wind speed, for example `Mon: 3 to 9 C, wind 14 km/h`.\n\n```js\nreturn `${day.name}: ${day.low} to ${day.high} C, wind ${day.wind} km/h`;\n```\n\n**What to know**\n\n- Days without a `wind` value print `undefined`. I left that alone because every caller sets it.\n- The new test passes.'
    ),
    at(5)
  );
  addSpending(store, [code.id, plan.id, regex.id]);
  store.saveSettings({
    ...store.settings(),
    budget: 40,
    dailyLimit: 5,
    monthlyLimit: 25,
    templates: [{ name: 'Changelog entry', text: 'Write a changelog entry for this change.' }]
  });
}
function addSpending(store: Store, sessions: string[]) {
  for (const [index, days] of [0, 0, 1, 1, 2, 3, 5, 6, 8, 11, 12, 15, 19, 21, 26].entries()) {
    spend(store, sessions[index % 3], ['claude-opus-5-6', 'openai:gpt-6.2-sol', 'gemini:gemini-helium'][index % 3], days, {
      input_tokens: 9000 + index * 1700,
      cache_creation_input_tokens: 12000,
      cache_read_input_tokens: 90000 + index * 4000,
      output_tokens: 14000 + index * 2100,
      estimated: index === 7
    });
  }
}
