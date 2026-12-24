// The form that connects a provider: its fields, a button that says what it does, and the reason next to it when that did not work.
import { refreshApp } from '../actions/tasks.ts';
import { messageOf } from '../core/api.ts';
import { changed } from '../core/changes.ts';
import { h } from '../core/dom.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import type { Form } from './settings-rows.ts';

// After a change, everything that depends on the providers is drawn again.
export async function reload(form: Form) {
  await refreshApp();
  changed('open', 'composer');
  form.redraw();
}

interface ConnectOptions {
  fields: Node[];
  main: boolean;
  // What the button says now, and while it works.
  verb: () => string;
  waiting: string;
  // Resolves to false when there was nothing to send yet.
  send: () => Promise<void> | false;
}
export function connectForm({ fields, main, verb, waiting, send }: ConnectOptions) {
  const problem = h('div');
  const connect = button({ label: verb(), kind: main ? 'main' : undefined, submit: true });
  const name = (text: string) => connect.lastElementChild?.replaceChildren(text);
  const node = h('form', { class: 'provider-key', noValidate: true }, fields, connect);
  node.addEventListener('submit', async event => {
    event.preventDefault();
    problem.replaceChildren();
    const sent = send();
    if (!sent) return;
    connect.disabled = true;
    connect.setAttribute('aria-busy', 'true');
    name(waiting);
    try {
      await sent;
    } catch (error) {
      problem.replaceChildren(note('bad', messageOf(error)));
      problem.scrollIntoView({ block: 'nearest' });
      connect.disabled = false;
      connect.removeAttribute('aria-busy');
      name(verb());
    }
  });
  return { node, problem, rename: () => name(verb()) };
}
