// Adding an MCP server, or giving one another command or other values. The program only starts after the user has read what exactly will run.
import { refreshApp } from '../actions/tasks.ts';
import { messageOf, post } from '../core/api.ts';
import { h } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { readCommandLine, writeCommandLine } from '../logic/command-line.ts';
import { nameRule, readPasted, secretIn, unfinished, type PastedServer } from '../logic/server-paste.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { askConfirm, openDialog } from '../parts/dialog.ts';
import { setting } from '../parts/field.ts';
import { toast } from '../parts/toast.ts';
import { t } from '../texts/index.ts';
import type { McpServersView, McpServerView } from '../../src/page-data.ts';

// --- The values that only this server gets ---
interface ValueRow {
  node: HTMLElement;
  name: HTMLInputElement;
  value: HTMLInputElement;
}
const valueRule = /^[A-Za-z_]\w{0,99}$/;
// `saved`: names whose values are there already. They never come back to the page, so an empty field stands for them.
class Values {
  readonly node = h('div', { class: 'stack near' });
  private rows: ValueRow[] = [];
  private readonly saved: ReadonlySet<string>;
  private readonly add = button({ label: t('servers.valueAdd'), icon: 'plus', small: true, onclick: () => this.addRow().name.focus() });
  constructor(saved: string[]) {
    this.saved = new Set(saved);
    this.fill(Object.fromEntries(saved.map(name => [name, ''])));
  }
  fill(values: Record<string, string>) {
    this.rows = [];
    this.node.replaceChildren(this.add);
    for (const [name, value] of Object.entries(values)) this.addRow(name, value);
  }
  read(): Record<string, string> {
    return Object.fromEntries(this.rows.map(({ name, value }) => [name.value.trim(), value.value]));
  }
  // What is wrong, and the field it is about.
  problem(): { text: string; field: HTMLInputElement } | null {
    const seen = new Set<string>();
    for (const { name, value } of this.rows) {
      const key = name.value.trim();
      if (!valueRule.test(key)) return { text: t('servers.error.valueName'), field: name };
      if (seen.has(key)) return { text: t('servers.error.valueTwice', { name: key }), field: name };
      if (!value.value && !this.saved.has(key)) return { text: t('servers.error.value', { name: key }), field: value };
      seen.add(key);
    }
    return null;
  }
  private addRow(name = '', value = ''): ValueRow {
    const field = (text: string, given: string, type: string, placeholder: string) =>
      h('input', { class: 'input', type, value: given, placeholder, autocomplete: 'off', spellcheck: false, 'aria-label': text });
    const row: ValueRow = {
      name: field(t('servers.valueName'), name, 'text', 'API_TOKEN'),
      value: field(t('servers.value'), value, 'password', t(this.saved.has(name) ? 'servers.valueKeep' : 'servers.value')),
      node: h('div', { class: 'server-value' })
    };
    const remove = () => {
      this.rows = this.rows.filter(item => item !== row);
      row.node.remove();
      this.add.focus();
    };
    row.name.classList.add('code');
    row.node.append(
      row.name,
      row.value,
      button({ label: t('servers.valueRemove'), icon: 'close', only: 'icon', kind: 'plain', onclick: remove })
    );
    this.rows.push(row);
    this.add.before(row.node);
    return row;
  }
}

// --- What was pasted ---
function pasteField(use: (server: PastedServer) => void): HTMLElement {
  const said = h('div', { role: 'status' });
  const box = h('textarea', { class: 'input area code', rows: 3, spellcheck: false, placeholder: '{ "mcpServers": { … } }' });
  const take = (server: PastedServer) => {
    use(server);
    // It may hold a token, which is in its own field now.
    box.value = '';
    said.replaceChildren(note('good', t('servers.pasted', { name: server.name })));
  };
  const read = (text: string) => {
    const found = readPasted(text);
    if (!Array.isArray(found)) said.replaceChildren(note('warn', t(`servers.paste.${found}`)));
    else if (found.length === 1) take(found[0]);
    else {
      const choices = found.map(server => button({ label: server.name, small: true, onclick: () => take(server) }));
      said.replaceChildren(note('', t('servers.pastedMany')), h('div', { class: 'row wrap' }, choices));
    }
  };
  box.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text.trim()) return;
    event.preventDefault();
    box.value = text;
    read(text);
  });
  box.addEventListener('change', () => {
    if (box.value.trim()) read(box.value);
    else said.replaceChildren();
  });
  return h(
    'div',
    { class: 'stack near' },
    setting({ name: t('servers.paste'), hint: t('servers.pasteHint'), control: box, tall: true }).node,
    said
  );
}

// --- The last look before a program starts ---
const fromInternet = /^(npx|uvx|bunx|pipx|docker|podman)(\.exe)?$/i;
const base = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
function askStart(words: string[], values: string[]): Promise<boolean> {
  const [program, ...args] = words;
  const secret = secretIn(words);
  const text = h(
    'div',
    { class: 'stack' },
    h('p', null, t('servers.startText')),
    codeBox(program, { title: t('servers.startProgram'), wrap: true, copyable: false }),
    args.length ? codeBox(args.join('\n'), { title: t('servers.startArguments'), wrap: true, copyable: false }) : null,
    values.length ? h('p', null, t('servers.startValues', { names: values.join(', ') })) : null,
    fromInternet.test(base(program)) ? h('p', { class: 'quiet' }, t('servers.startDownload', { program: base(program) })) : null,
    secret ? note('warn', t('servers.secret', { part: secret })) : null
  );
  return askConfirm({ title: t('servers.startTitle'), text, yes: t('servers.startYes'), danger: true });
}

interface Options {
  // The one to change. Without it, a new one is added.
  server?: McpServerView;
  // The servers that are there, whose names are taken.
  view?: McpServersView;
  done: (view: McpServersView) => void;
}
interface Entered {
  name: string;
  words: string[];
  values: Record<string, string>;
}
function serverForm({ server, view }: Options) {
  const before = server ? writeCommandLine([server.command.executable, ...server.command.args]) : '';
  const nameField = h('input', { class: 'input', value: server?.name ?? '', maxLength: 24, autocomplete: 'off', spellcheck: false });
  const commandField = h('textarea', {
    class: 'input area code',
    rows: 2,
    value: before,
    spellcheck: false,
    placeholder: 'npx -y some-server'
  });
  const values = new Values(server?.secrets ?? []);
  const saved = page.app.savedKeys.state === 'ready';
  const name = setting({ name: t('servers.name'), hint: t('servers.nameHint'), control: nameField });
  const command = setting({ name: t('servers.command'), hint: t('servers.commandHint'), control: commandField, tall: true });
  const secrets = setting({
    name: t('servers.values'),
    hint: `${t('servers.valuesHint')} ${t(saved ? 'servers.valuesSaved' : 'servers.valuesUnsaved')}`,
    control: values.node,
    tall: true
  });
  const fill = (pasted: PastedServer) => {
    nameField.value = pasted.name;
    commandField.value = writeCommandLine(pasted.words);
    values.fill(pasted.values);
    for (const row of [name, command, secrets]) row.showError('');
  };
  const fields = h(
    'fieldset',
    { class: 'stack' },
    server ? null : pasteField(fill),
    h('div', null, server ? null : name.node, command.node, secrets.node)
  );
  const nameProblem = (called: string) => {
    if (!nameRule.test(called)) return t('servers.error.name');
    const taken = !server && view?.servers.some(other => other.name.toLowerCase() === called.toLowerCase());
    return taken ? t('servers.error.taken', { name: called }) : '';
  };
  // Everything that is wrong is said next to its field, and the first one gets the focus.
  const read = (): Entered | null => {
    const called = nameField.value.trim();
    const words = readCommandLine(commandField.value) ?? [];
    const checks = [
      { row: name, field: nameField, text: nameProblem(called) },
      { row: command, field: commandField, text: commandProblem(commandField.value) },
      { row: secrets, ...(values.problem() ?? { field: nameField, text: '' }) }
    ];
    for (const { row, text } of checks) row.showError(text);
    const wrong = checks.find(({ text }) => text);
    wrong?.field.focus();
    return wrong ? null : { name: called, words, values: values.read() };
  };
  return {
    fields,
    read,
    now: () => JSON.stringify([nameField.value, commandField.value, values.read()]),
    otherCommand: () => commandField.value !== before
  };
}
function commandProblem(line: string): string {
  const words = readCommandLine(line);
  if (!words) return t('servers.error.quote');
  if (!words.length) return t('servers.error.command');
  const part = unfinished(words);
  return part ? t('servers.error.gap', { part }) : '';
}

export function openServerDialog({ server, view, done }: Options) {
  const { fields, read, now, otherCommand } = serverForm({ server, view, done });
  const said = h('div', { role: 'status' });
  const form = h('form', { class: 'stack', id: 'server-form', noValidate: true }, fields, said);
  const go = button({ label: t(server ? 'servers.save' : 'servers.continue'), kind: 'main', submit: true });
  go.setAttribute('form', form.id);
  const start = now();
  // While the server starts: what stops it.
  let starting: AbortController | null = null;
  const working = (stop: AbortController | null, ...text: Node[]) => {
    starting = stop;
    fields.disabled = !!stop;
    go.disabled = !!stop;
    go.setAttribute('aria-busy', String(!!stop));
    said.replaceChildren(...text);
  };
  const save = async ({ name, words: [executable, ...args], values }: Entered) => {
    const stop = new AbortController();
    working(stop, note('', t('servers.starting', { name })));
    try {
      const address = server ? `/api/servers/${server.id}` : '/api/servers';
      const answer = await post<McpServersView & { kept: boolean }>(address, { name, executable, args, secrets: values }, stop.signal);
      dialog.close();
      done(answer);
      const count = answer.servers.find(other => other.name === name)?.tools.length ?? 0;
      toast(t(server ? 'servers.saved' : 'servers.added', { name, count }), { kind: 'good' });
      const hasValues = Object.keys(values).length > 0;
      if (!answer.kept) toast(t(hasValues ? 'servers.notKept' : 'servers.notForgotten', { name }), { kind: 'bad' });
      await refreshApp().catch(error => toast(messageOf(error), { kind: 'bad' }));
    } catch (error) {
      working(null, ...(stop.signal.aborted ? [] : [note('bad', messageOf(error))]));
      said.scrollIntoView({ block: 'nearest' });
    }
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const entered = starting ? null : read();
    if (entered && (!otherCommand() || (await askStart(entered.words, Object.keys(entered.values))))) await save(entered);
  });
  const mayClose = async () => {
    const texts = { title: t('settings.discardTitle'), text: t('servers.discardText'), yes: t('settings.discard'), no: t('settings.keep') };
    if (!starting && now() !== start && !(await askConfirm({ ...texts, danger: true }))) return false;
    starting?.abort();
    return true;
  };
  // While the server starts, this stops it and leaves the form as it is.
  const cancel = async () => {
    if (starting) starting.abort();
    else if (await mayClose()) dialog.close();
  };
  const dialog = openDialog({
    title: server ? t('servers.editTitle', { name: server.name }) : t('servers.addTitle'),
    body: form,
    foot: [button({ label: t('action.cancel'), onclick: () => void cancel() }), go],
    mayClose
  });
  form.querySelector('textarea')?.focus();
}
