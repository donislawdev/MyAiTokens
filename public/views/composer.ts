// The box to write in, with the choices that apply to the next message.
import { askForKey, cancelEdit, focusPrompt, send, stop } from '../actions/conversations.ts';
import { chooseApprovals, chooseModel, chooseThinking, chooseWeb, savedPrompts, saveSettings } from '../actions/choices.ts';
import { messageOf, post } from '../core/api.ts';
import { drawOn } from '../core/changes.ts';
import { addText, composer, write } from '../core/composer.ts';
import { h, icon, show, showOne } from '../core/dom.ts';
import { busy, company, here, keyMissing, live, mode, model, openId, page, project, serverTools } from '../core/page.ts';
import { attachmentKind, attachmentProblem, messageLimit, readText, type Attachment } from '../logic/attachments.ts';
import { providerOf, thinkingOf } from '../logic/models.ts';
import { presets } from '../logic/presets.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { askText } from '../parts/dialog.ts';
import { chooser, menuButton, searchFrom, type Choice } from '../parts/menu.ts';
import { toast } from '../parts/toast.ts';
import { compact, money, t } from '../texts/index.ts';
import type { TurnEstimate } from '../../src/page-data.ts';
import type { ApprovalMode, WebAccess } from '../../src/types.ts';
import { modelChoices, modelLabel, priceNote, thinkingChoices, thinkingName, thinkingNote } from './model-choice.ts';
import { openSettings } from './settings.ts';

// --- Files ---
const readUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error(file.name));
    reader.readAsDataURL(file);
  });
async function read(file: File): Promise<Attachment | null> {
  const kind = attachmentKind(file);
  const { name, size } = file;
  if (kind !== 'text') return { name, size, kind, dataUrl: await readUrl(file) };
  const text = readText(await file.arrayBuffer());
  return text === null ? null : { name, size, kind, text };
}
async function attach(files: Iterable<File>) {
  // The files go to the message that was open when they were chosen, also when the user moves on while they are being read.
  const draft = composer;
  for (const file of files) {
    const problem = await attachOne(file, draft);
    if (problem) toast(problem === 'tooMany' ? t('attach.tooMany') : t(`attach.${problem}`, { name: file.name }), { kind: 'bad' });
    if (problem === 'tooMany') return;
  }
}
async function attachOne(file: File, draft: typeof composer) {
  const problem = attachmentProblem(file, draft.attachments);
  if (problem) return problem;
  let attachment;
  try {
    attachment = await read(file);
  } catch {
    return 'unreadable';
  }
  if (!attachment) return 'notText';
  // Something else may have been attached while this file was being read.
  if (attachmentProblem(file, draft.attachments)) return 'tooMany';
  draft.attachments = [...draft.attachments, attachment];
  if (draft === composer) write({});
  return null;
}
const chip = (item: Attachment) =>
  h(
    'div',
    { class: 'attachment' },
    item.kind === 'image' && item.dataUrl ? h('img', { src: item.dataUrl, alt: '' }) : icon('file', 'small'),
    h('span', { class: 'cut' }, item.name),
    button({
      label: t('attach.remove', { name: item.name }),
      icon: 'close',
      only: 'icon',
      kind: 'plain',
      small: true,
      onclick: () => {
        write({ attachments: composer.attachments.filter(other => other !== item) });
        focusPrompt();
      }
    })
  );

// --- Saved prompts ---
const insert = (text: string) => {
  addText(text);
  focusPrompt();
};
async function savePrompt() {
  const text = composer.text.trim();
  if (!text) {
    toast(t('composer.templateEmpty'));
    focusPrompt();
    return;
  }
  const name = await askText({
    title: t('composer.templateTitle'),
    label: t('composer.templateName'),
    yes: t('conversation.save'),
    maxLength: 60
  });
  if (!name) return;
  await saveSettings({ templates: [...savedPrompts(), { name, text }] });
  toast(t('composer.templateSaved'), { kind: 'good' });
}
const promptMenu = () =>
  menuButton(
    t('composer.templates'),
    () => [
      { label: t('composer.templatesOwn'), items: savedPrompts().map(({ name, text }) => ({ label: name, run: () => insert(text) })) },
      {
        label: t('composer.templatesReady'),
        items: mode() === 'code' ? presets.map(({ name, text }) => ({ label: t(name), run: () => insert(text) })) : []
      },
      { items: [{ label: t('composer.templateSave'), icon: 'plus', run: savePrompt }] }
    ],
    { name: 'template', tip: t('composer.templatesHint') }
  );

// --- The choices ---
const modes: ApprovalMode[] = ['manual', 'edits', 'all'];
const webs: WebAccess[] = ['off', 'ask', 'on'];
function choices(): HTMLElement[] {
  const { settings } = page.app;
  const name = model();
  const running = busy();
  const groups = () => modelChoices({ also: name });
  const count = groups().reduce((sum, group) => sum + group.choices.length, 0);
  const noWeb = !!providerOf(page.app, name)?.noWebSearch;
  const web = noWeb ? 'off' : settings.webAccess;
  const levels = (): { label?: string; choices: Choice<typeof settings.thinkingLevel>[] }[] => [
    { label: thinkingNote(name) || undefined, choices: thinkingChoices(name) }
  ];
  return [
    chooser({
      label: t('model.label'),
      tip: t(openId() ? 'model.hint' : 'model.hintNew'),
      text: modelLabel(name),
      top: priceNote(groups()),
      value: name,
      icon: 'model',
      class: 'model',
      alert: keyMissing(),
      disabled: running,
      groups,
      search: searchFrom(count, t('model.search')),
      none: t('model.none'),
      foot: { label: t('model.connect'), icon: 'key', run: () => openSettings('providers') },
      onpick: chooseModel
    }),
    chooser({
      label: t('thinking.label'),
      tip: t('thinking.hint'),
      text: thinkingName(name, settings.thinkingLevel),
      name: t('thinking.value', { level: t(`thinking.${thinkingOf(page.app, name, settings.thinkingLevel).level}`) }),
      value: settings.thinkingLevel,
      icon: 'thinking',
      disabled: running,
      groups: levels,
      onpick: chooseThinking
    }),
    chooser({
      label: t('web.label'),
      tip: t('web.hint'),
      text: t(`web.${web}`),
      name: t('web.value', { choice: t(`web.${web}`) }),
      value: web,
      icon: 'web',
      groups: () => [
        {
          choices: noWeb
            ? [{ value: 'off', label: t('web.off'), more: t('web.about.none') }]
            : webs.map(value => ({ value, label: t(`web.${value}`), more: t(`web.about.${value}`) }))
        }
      ],
      onpick: chooseWeb
    }),
    ...(mode() === 'code'
      ? [
          chooser({
            label: t('approvals.label'),
            tip: t('approvals.hint'),
            text: t(`approvals.${settings.autoApprove}`),
            value: settings.autoApprove,
            icon: 'shield',
            alert: settings.autoApprove === 'all',
            groups: () => [
              { choices: modes.map(value => ({ value, label: t(`approvals.${value}`), more: t(`approvals.about.${value}`) })) }
            ],
            onpick: chooseApprovals
          })
        ]
      : []),
    ...(serverTools()
      ? [
          button({
            label: t('servers.chip', { count: serverTools() }),
            icon: 'plug',
            kind: 'plain',
            tip: t('servers.chipHint'),
            onclick: () => openSettings('servers')
          })
        ]
      : [])
  ];
}

// --- What the message would cost ---
let estimate = { of: '', text: '' };
const estimated = () => JSON.stringify([openId(), mode(), project(), model(), composer.text, composer.attachments.map(file => file.name)]);
async function count() {
  const id = openId();
  const of = estimated();
  const { text, attachments } = composer;
  const texts = attachments.filter(file => file.kind === 'text');
  if (!text.trim()) {
    toast(t('composer.sendFirst'));
    focusPrompt();
    return;
  }
  if (!id && mode() === 'code' && !project()) {
    toast(t('composer.projectFirst'));
    return;
  }
  try {
    const message = { text, attachments: texts.map(file => ({ name: file.name, text: file.text })) };
    const { mode: kind, project: repo, instructions } = page.next;
    const { inputTokens, newTokens, costWarm, costCold, outputPer1k, cacheMode } = await post<TurnEstimate>(
      id ? `/api/sessions/${id}/estimate` : '/api/estimate',
      id ? message : { ...message, mode: kind, repo, instructions }
    );
    const said = { tokens: compact(inputTokens), cost: money(costWarm), output: money(outputPer1k) };
    estimate = {
      of,
      text: [
        newTokens < inputTokens ? t('composer.estimateResult', { ...said, fresh: compact(newTokens) }) : t('composer.estimateNew', said),
        cacheMode !== 'off' && costWarm < costCold ? t('composer.estimateCold', { cost: money(costCold) }) : '',
        texts.length < attachments.length ? t('composer.estimateMedia') : ''
      ]
        .filter(Boolean)
        .join(' ')
    };
  } catch (error) {
    toast(messageOf(error), { kind: 'bad' });
  }
  write({}, false);
}
// Everything that the choices under the text depend on: they are drawn again when it is not the same any more.
function choicesNow(): string {
  const { settings, models, catalogue, providers } = page.app;
  const { thinkingLevel, webAccess, autoApprove } = settings;
  const keys = providers.map(provider => provider.configured);
  return JSON.stringify([
    model(),
    mode(),
    busy(),
    thinkingLevel,
    webAccess,
    autoApprove,
    models.length,
    catalogue.length,
    keys,
    serverTools()
  ]);
}
// Where the message goes, or what is missing before it can go there.
function whoAnswers(): string {
  if (!keyMissing()) return t(here() ? 'composer.here' : 'composer.privacy', { company: company() });
  if (!page.app.configured) return t('composer.needsAnyKey');
  return t(here() ? 'composer.needsProgram' : 'composer.needsKey', { company: company() });
}
function footer(): HTMLElement {
  // A model on this computer costs nothing, so there is nothing to count.
  const last = here() ? undefined : page.lastTurn.get(openId() ?? '');
  const known = estimate.of === estimated() ? estimate.text : '';
  const turn = last
    ? [
        t(last.estimated ? 'composer.turnCostEstimated' : 'composer.turnCost', { cost: money(last.cost) }),
        last.cached ? t('composer.turnSaved', { tokens: compact(last.cached) }) : ''
      ]
        .filter(Boolean)
        .join(', ')
    : '';
  return h(
    'div',
    { class: 'composer-foot' },
    h('span', { class: known ? 'soft' : '' }, known || whoAnswers()),
    h(
      'span',
      { class: 'row' },
      turn && h('span', { class: 'number' }, turn),
      // Without any key at all, the same button is in the middle of the page.
      keyMissing()
        ? page.app.configured && button({ label: t('welcome.connect'), icon: 'key', small: true, kind: 'plain', onclick: askForKey })
        : !here() && button({ label: t('composer.estimate'), small: true, kind: 'plain', tip: t('composer.estimateHint'), onclick: count })
    )
  );
}

function listen(text: HTMLTextAreaElement, submit: () => void) {
  text.addEventListener('input', () => {
    write({ text: text.value });
  });
  text.addEventListener('keydown', event => {
    // Enter that finishes a word in a Japanese or Chinese keyboard does not send the message.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape' && composer.editing) {
      event.preventDefault();
      cancelEdit();
    }
  });
  text.addEventListener('paste', event => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (pasted.length) {
      event.preventDefault();
      void attach(pasted);
      return;
    }
    // The browser would cut the text without a word.
    const size = text.value.length - (text.selectionEnd - text.selectionStart) + (event.clipboardData?.getData('text/plain').length ?? 0);
    if (size > messageLimit) {
      event.preventDefault();
      toast(t('composer.tooLong', { most: messageLimit }), { kind: 'bad' });
    }
  });
}
const stopButton = () => button({ label: t('composer.stop'), icon: 'stop', tip: t('composer.stopHint'), onclick: stop });
const sendButton = (onclick: () => void) =>
  button({
    label: t('composer.send'),
    icon: 'up',
    kind: 'main',
    tip: t('composer.sendHint'),
    disabled: page.sending || !composer.text.trim(),
    onclick
  });
// Files can be dropped anywhere on the page. Without this, the browser would leave the page and open the file.
function acceptDrops(place: HTMLElement) {
  const carries = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');
  document.addEventListener('dragover', event => {
    if (carries(event)) {
      event.preventDefault();
      place.classList.add('dropping');
    }
  });
  document.addEventListener('dragleave', event => {
    if (!event.relatedTarget) place.classList.remove('dropping');
  });
  document.addEventListener('drop', event => {
    place.classList.remove('dropping');
    if (carries(event)) {
      event.preventDefault();
      void attach([...(event.dataTransfer?.files ?? [])]);
    }
  });
}

export function composerView(): HTMLElement {
  const text = h('textarea', { id: 'prompt', rows: 1, 'aria-label': t('composer.label'), maxLength: messageLimit });
  const file = h('input', { type: 'file', multiple: true, hidden: true });
  const editing = h('div');
  const files = h('div', { class: 'attachments' });
  const options = h('div', { class: 'composer-options' });
  const act = h('div');
  const foot = h('div');
  const add = button({
    label: t('composer.attach'),
    icon: 'attach',
    only: 'icon',
    kind: 'plain',
    tip: t('composer.attachHint'),
    onclick: () => file.click()
  });
  const place = h(
    'div',
    { class: 'composer' },
    editing,
    files,
    text,
    h('div', { class: 'composer-bar' }, add, promptMenu(), options, act),
    file,
    h('div', { class: 'composer-drop', 'aria-hidden': 'true' }, icon('attach'), t('composer.dropHere'))
  );
  const grow = () => {
    text.style.height = 'auto';
    text.style.height = `${text.scrollHeight}px`;
  };
  // The box is emptied here and not with the next drawing, so a letter typed right after Enter belongs to the next message.
  const submit = () => {
    if (!busy()) {
      void send();
      text.value = composer.text;
    }
  };

  listen(text, submit);
  file.addEventListener('change', () => {
    void attach([...(file.files ?? [])]);
    file.value = '';
    focusPrompt();
  });
  acceptDrops(place);
  // The box has another width after the window or a side panel changed, so the text has other lines.
  new ResizeObserver(grow).observe(place);

  drawOn(['composer', 'open', 'app', 'run'], () => {
    const running = !!live();
    const asked = !!page.open?.messages.length;
    if (text.value !== composer.text) {
      text.value = composer.text;
    }
    const first = mode() === 'code' ? 'composer.code' : 'composer.chat';
    text.placeholder = running ? t('composer.busy') : t(asked ? 'composer.next' : first);
    grow();
    showOne(editing, String(!!composer.editing), () =>
      composer.editing
        ? note('', t('composer.editing'), button({ label: t('composer.editCancel'), small: true, onclick: cancelEdit }))
        : null
    );
    editing.hidden = !composer.editing;
    show(
      files,
      composer.attachments.map((item, index) => ({ key: `${index} ${item.name}`, draw: () => chip(item) }))
    );
    files.hidden = !composer.attachments.length;
    showOne(options, choicesNow(), () => h('div', { class: 'contents' }, choices()));
    showOne(act, `${running} ${page.sending} ${!!composer.text.trim()}`, () => (running ? stopButton() : sendButton(submit)));
    showOne(
      foot,
      JSON.stringify([
        company(),
        keyMissing(),
        page.app.configured,
        estimate.of === estimated(),
        estimate.text,
        page.lastTurn.get(openId() ?? '')
      ]),
      footer
    );
  });
  return h('div', { class: 'composer-place' }, h('div', { class: 'reading' }, place, foot));
}
