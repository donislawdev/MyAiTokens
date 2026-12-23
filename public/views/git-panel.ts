// The Git tab: what changed since the last commit, a commit of the ticked files, and reviews.
import { focusPrompt, loadFile } from '../actions/conversations.ts';
import { loadConversation } from '../actions/tasks.ts';
import { get, messageOf, post } from '../core/api.ts';
import { changed, drawOn } from '../core/changes.ts';
import { write } from '../core/composer.ts';
import { h, icon, show, showOne, type Entry } from '../core/dom.ts';
import { busy, company, model, openId, page } from '../core/page.ts';
import { providerOf } from '../logic/models.ts';
import { reviewPrompt } from '../logic/review.ts';
import { empty, fold, label, loading, note, pathText } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { askConfirm, openDialog } from '../parts/dialog.ts';
import { gitView } from '../parts/diff-view.ts';
import { segments } from '../parts/field.ts';
import { toast } from '../parts/toast.ts';
import { dateTime, money, percent, t } from '../texts/index.ts';
import type { BatchPreview, BatchView, ChangedFile, GitStatus } from '../../src/page-data.ts';

const address = (rest: string) => `/api/sessions/${openId()}/${rest}`;
// The files that the user does not want in the commit. Everything else is ticked, also a file that changes later.
const left = new Set<string>();
let batches: { of: string; list: BatchView[] } = { of: '', list: [] };
let problem = '';

async function loadGit() {
  const id = openId();
  if (!id) return;
  try {
    const status = await get<GitStatus>(address('git'));
    if (id !== openId()) return;
    page.git = status;
    problem = '';
  } catch (error) {
    problem = messageOf(error);
  }
  changed('git');
  // Nobody waits for this. The files are there already.
  void loadBatches().catch(() => {
    /* The list of batches is not worth a message of its own; the button there says what is wrong. */
  });
}
// Asking for the batches also makes the app fetch results that are ready.
async function loadBatches() {
  const id = openId();
  if (!id || !providerOf(page.app, model())?.batchRate) return;
  const { finished, batches: list } = await get<{ finished: string[]; batches: BatchView[] }>(address('batches'));
  batches = { of: id, list };
  changed('git');
  if (finished.length) {
    await loadConversation(id, { again: true });
    toast(t('batch.finished'), { kind: 'good' });
  }
  return finished.length;
}

const open = (title: string, body: HTMLElement) => openDialog({ title, body, size: 'wide' });
async function openChange({ status, path }: ChangedFile) {
  // Git does not know a new file yet, so there is nothing to compare it with.
  if (status === '??') open(path, codeBox(await loadFile(path)));
  else open(path, gitView((await get<{ diff: string }>(address(`git/diff?path=${encodeURIComponent(path)}`))).diff));
}
// The two letters of Git in a word. Git gives them for what is staged and for what is not; the app does not make a difference.
function wordOf(status: string): string {
  if (status === '??') return t('git.status.new');
  if (/U|AA|DD/.test(status)) return t('git.status.conflict');
  return t(
    /[RC]/.test(status)
      ? 'git.status.renamed'
      : status.includes('D')
        ? 'git.status.deleted'
        : status.includes('A')
          ? 'git.status.new'
          : 'git.status.changed'
  );
}
function row(file: ChangedFile): Entry {
  const { path, status, sensitive, original } = file;
  return {
    key: path,
    stamp: JSON.stringify([status, sensitive, original]),
    draw: () => {
      const box = h('input', {
        type: 'checkbox',
        class: 'check',
        checked: !sensitive && !left.has(path),
        disabled: sensitive,
        'aria-label': t('git.select', { path })
      });
      box.addEventListener('change', () => {
        if (box.checked) left.delete(path);
        else left.add(path);
      });
      const view = h('button', { type: 'button', 'aria-label': t('git.view', { path }) }, pathText(path));
      view.addEventListener('click', () => {
        openChange(file).catch(error => toast(messageOf(error), { kind: 'bad' }));
      });
      return h(
        'div',
        { class: 'list-row' },
        box,
        view,
        sensitive ? h('span', { class: 'warn', 'data-tip': t('git.secret') }, icon('key', 'small')) : null,
        original ? h('span', { class: 'quiet', 'data-tip': t('git.renamed', { path: original }) }, icon('info', 'small')) : null,
        h('span', { class: 'fine' }, wordOf(status))
      );
    }
  };
}

function commitForm(): HTMLElement {
  const message = h('textarea', { class: 'input area', rows: 2, placeholder: t('git.message'), 'aria-label': t('git.message') });
  const commit = async () => {
    const paths = page.git?.available ? page.git.files.filter(file => !file.sensitive && !left.has(file.path)).map(file => file.path) : [];
    if (!paths.length) {
      toast(t('git.commitNone'));
      return;
    }
    if (!message.value.trim()) {
      toast(t('git.commitNoMessage'));
      message.focus();
      return;
    }
    await post(address('git/commit'), { message: message.value.trim(), paths });
    message.value = '';
    left.clear();
    toast(t('git.committed'), { kind: 'good' });
    await loadGit();
  };
  return h(
    'div',
    { class: 'stack near' },
    message,
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'fine grow' }, t('git.commitHint')),
      button({ label: t('git.commit'), icon: 'check', onclick: commit })
    )
  );
}
function reviewForm(): HTMLElement {
  const target = h('input', { class: 'input', placeholder: t('review.placeholder'), 'aria-label': t('review.target') });
  const form = h(
    'form',
    { class: 'stack near' },
    h('p', { class: 'fine' }, t('review.text')),
    target,
    h('p', { class: 'fine' }, t('review.targetHint')),
    h('div', { class: 'row end' }, button({ label: t('review.prepare'), submit: true }))
  );
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      write({ text: reviewPrompt(target.value) });
      focusPrompt();
      toast(t('review.ready'));
    } catch (error) {
      toast(messageOf(error), { kind: 'bad' });
      target.focus();
    }
  });
  return form;
}
type Scope = 'changed' | 'filter' | 'all';
const scopes: Scope[] = ['changed', 'filter', 'all'];
function batchForm(): HTMLElement {
  let scope: Scope = 'changed';
  const instruction = h('textarea', { class: 'input area', rows: 3, value: t('batch.usual'), 'aria-label': t('batch.instruction') });
  const filter = h('input', { class: 'input', placeholder: t('batch.filter'), 'aria-label': t('batch.filter'), hidden: true });
  const about = h('p', { class: 'fine' }, t('batch.about.changed'));
  const which = segments(
    t('batch.scope'),
    scopes.map(value => ({ value, label: t(`batch.scope.${value}`) })),
    scope,
    value => {
      scope = value;
      filter.hidden = value !== 'filter';
      about.textContent = t(`batch.about.${value}`);
    }
  );
  const submit = async () => {
    const what = { instruction: instruction.value.trim(), scope, filter: filter.value };
    if (!what.instruction) {
      toast(t('batch.noInstruction'));
      instruction.focus();
      return;
    }
    // This only counts the files and the cost, so the size of a project is never a surprise.
    const {
      files,
      model: name,
      likely,
      allowance,
      skipped,
      skippedExamples
    } = await post<BatchPreview>(address('batch'), { ...what, preview: true });
    if (!files) {
      toast(t('batch.noFiles'));
      return;
    }
    const out = skipped
      ? `\n\n${t('batch.skipped', { count: skipped, examples: skippedExamples.map(item => `${item.path} (${item.reason})`).join(', ') })}`
      : '';
    if (
      !(await askConfirm({
        title: t('batch.confirmTitle', { count: files }),
        text: t('batch.confirmText', { model: name, likely: money(likely), allowance: money(allowance) }) + out,
        yes: t('batch.confirm')
      }))
    ) {
      return;
    }
    await post(address('batch'), what);
    toast(t('batch.sent'), { kind: 'good' });
    await loadBatches();
  };
  const rate = percent(providerOf(page.app, model())?.batchRate ?? 1);
  const list = h('div', { class: 'stack near' });
  drawBatches = () =>
    show(
      list,
      (batches.of === openId() ? batches.list : []).slice(0, 5).map(({ id, created, files, status, note: more }) => ({
        key: id,
        stamp: status,
        draw: () =>
          h(
            'div',
            { class: 'fine' },
            t('batch.row', { count: files, date: dateTime(created) }),
            ', ',
            status === 'ended' ? t('batch.done') : t('batch.waiting'),
            more ? `. ${more}` : ''
          )
      }))
    );
  drawBatches();
  return h(
    'div',
    { class: 'stack' },
    h('p', { class: 'fine' }, t('batch.text', { company: company(), rate })),
    instruction,
    which,
    about,
    filter,
    h(
      'div',
      { class: 'row wrap end' },
      button({
        label: t('batch.check'),
        kind: 'plain',
        small: true,
        onclick: async () => {
          if (!(await loadBatches())) toast(t('batch.checked'));
        }
      }),
      button({ label: t('batch.submit'), onclick: submit })
    ),
    list
  );
}
let drawBatches = () => {};

export function gitPanel(shown: () => boolean): HTMLElement {
  const head = h('div');
  const files = h('div', { class: 'list' });
  const commit = commitForm();
  const more = h('div');
  const box = h('div', { class: 'stack far' }, head, files, commit, more);
  let asking = '';
  let of: string | null = null;
  drawOn(['git', 'open', 'app', 'layout'], () => {
    if (!shown()) return;
    const id = openId();
    const { git } = page;
    if (of !== id) {
      of = id;
      problem = '';
      left.clear();
    }
    // Something may have changed again while Git was working. Then this asks once more.
    if (id && !git && !problem && asking !== id) {
      asking = id;
      void loadGit().finally(() => {
        asking = '';
        changed('git');
      });
    }
    showOne(
      head,
      JSON.stringify([
        id,
        git?.available,
        git?.available ? [git.branch, git.tracking, git.files.length, git.truncated, git.skippedFilters] : git?.message,
        problem,
        busy()
      ]),
      () => {
        if (!id) return empty(t('panel.codeOnly'), 'git');
        if (problem) return note('bad', problem, button({ label: t('start.retry'), small: true, onclick: loadGit }));
        if (!git) return loading();
        if (!git.available) return empty(git.message, 'git');
        const { branch, tracking, files: list, truncated, skippedFilters } = git;
        return h(
          'div',
          { class: 'stack near' },
          h(
            'div',
            { class: 'row' },
            icon('git', 'small'),
            h('strong', { class: 'grow cut', 'data-tip': tracking || undefined }, branch || t('git.detached')),
            button({ label: t('action.refresh'), icon: 'retry', only: 'icon', kind: 'plain', small: true, onclick: loadGit })
          ),
          h(
            'div',
            { class: 'row wrap' },
            h(
              'span',
              { class: 'quiet grow' },
              list.length ? t('git.changed', { count: list.length }) : t('git.clean'),
              truncated ? ` ${t('git.cut', { count: list.length })}` : ''
            ),
            list.length
              ? button({
                  label: t('git.viewAll'),
                  small: true,
                  onclick: async () => {
                    open(t('git.allTitle'), gitView((await get<{ diff: string }>(address('git/diff'))).diff));
                  }
                })
              : null
          ),
          skippedFilters ? note('', t('git.filters', { names: skippedFilters.join(', ') })) : null
        );
      }
    );
    const list = git?.available ? git.files : [];
    show(files, list.map(row));
    files.hidden = commit.hidden = !list.length;
    const batch = providerOf(page.app, model())?.batchRate;
    showOne(more, JSON.stringify([id, git?.available, batch]), () =>
      id && git?.available
        ? h(
            'div',
            { class: 'stack' },
            fold('git-review', [t('review.title')], reviewForm),
            batch
              ? fold('git-batch', [t('batch.title'), label(t('batch.discount', { share: percent(1 - batch) }), 'good')], batchForm)
              : null
          )
        : null
    );
    drawBatches();
  });
  return box;
}
