// Turns the stored messages into what the conversation shows: what the user wrote, what the model answered, and one line for each thing it
// did in between. Several requests of one turn read as one answer.
import type { ActionOf, Compaction, ContentBlock, StoredMessage, ToolInput } from '../../src/types.ts';
import type { ActionView } from '../../src/page-data.ts';

export interface Step { id: string; tool: string; input: ToolInput; state: 'done' | 'failed' | 'open' }
export type Work = { step: Step } | { thinking: string; id: string };
export interface Source { url: string; title: string }
export type Item =
  | { type: 'question'; id: string; message: StoredMessage; text: string; attached: number }
  // Who wrote the answer that follows: the model's name as it is saved, or empty when that is not known.
  | { type: 'author'; id: string; model: string }
  | { type: 'work'; id: string; work: Work[] }
  | { type: 'answer'; id: string; message: StoredMessage; text: string; sources: Source[] }
  // Everything above this line is sent as a summary.
  | { type: 'summarized'; id: string };

const attachedText = 'Attached file (untrusted content):';
const hidden = new Set(['update_plan']); // Shown as the plan itself.

export const isQuestion = (message: StoredMessage) => message.role === 'user' && !message.content.some(block => block.type === 'tool_result');
export const lastQuestion = (messages: StoredMessage[]) => messages.findLastIndex(message => isQuestion(message) && message.content.some(block => block.type === 'text'));
// `ctx` is "model|tools" with "|declined" behind it for an answer that was refused, "|stay|declined" when another model would not do
// better, or "model|stale".
export const writtenBy = (message: { ctx?: string }) => message.ctx?.split('|')[0] ?? '';
export const isDeclined = (message?: { ctx?: string }) => !!message?.ctx?.endsWith('|declined');
export const switchHelps = (message: { ctx?: string }) => isDeclined(message) && !message.ctx?.endsWith('|stay|declined');

function webAddress(value: unknown): string {
  try { const url = new URL(String(value)); return ['http:', 'https:'].includes(url.protocol) ? url.href : ''; } catch { return ''; }
}
// Pages that a search found or that were opened, each one once.
export function sourcesOf(content: ContentBlock[]): Source[] {
  const found = new Map<string, string>();
  const add = (address: unknown, title: unknown) => {
    const url = webAddress(address);
    if (url && !found.has(url)) found.set(url, String(title || new URL(url).hostname).slice(0, 160));
  };
  for (const block of content) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) for (const item of block.content) add(item.url, item.title);
    if (block.type === 'web_fetch_tool_result' && block.content?.url) add(block.content.url, block.content.content?.title);
    if (block.type === 'text') for (const citation of block.citations ?? []) add(citation.url, citation.title);
  }
  return [...found].map(([url, title]) => ({ url, title }));
}

export function conversationItems(messages: StoredMessage[], { compaction = null }: { compaction?: Pick<Compaction, 'from_id'> | null } = {}): Item[] {
  const items: Item[] = [], results = new Map<string, boolean>();
  for (const { content } of messages) for (const block of content) {
    if (block.type === 'tool_result') results.set(block.tool_use_id, block.is_error === true);
    if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') results.set(block.tool_use_id, !Array.isArray(block.content) && !!block.content?.error_code);
  }
  let author: string | null = null;
  const signed = (message: StoredMessage) => {
    const model = writtenBy(message);
    if (author !== model) items.push({ type: 'author', id: `author-${message.id}`, model });
    author = model;
  };
  const work = (message: StoredMessage, part: Work, index: number) => {
    signed(message);
    const last = items.at(-1);
    if (last?.type === 'work') last.work.push(part); else items.push({ type: 'work', id: `work-${message.id}-${index}`, work: [part] });
  };
  for (const message of messages) {
    if (compaction?.from_id === message.id) items.push({ type: 'summarized', id: 'summarized' });
    if (message.role === 'user') {
      const texts = message.content.filter(block => block.type === 'text');
      if (!isQuestion(message) || !texts.length) continue;
      items.push({ type: 'question', id: message.id, message, text: texts[0].text, attached: texts.filter(block => block.text.startsWith(attachedText)).length });
      author = null;
      continue;
    }
    let answer: Extract<Item, { type: 'answer' }> | null = null;
    message.content.forEach((block, index) => {
      if (block.type === 'thinking' && block.thinking?.trim()) work(message, { thinking: block.thinking.trim(), id: `${message.id}-${index}` }, index);
      else if ((block.type === 'tool_use' || block.type === 'server_tool_use') && !hidden.has(block.name)) {
        const failed = results.get(block.id);
        work(message, { step: { id: block.id, tool: block.name, input: block.input ?? {}, state: failed === undefined ? 'open' : failed ? 'failed' : 'done' } }, index);
      } else if (block.type === 'text' && block.text.trim()) {
        signed(message);
        if (answer && items.at(-1) === answer) answer.text += `\n\n${block.text}`;
        else items.push(answer = { type: 'answer', id: `${message.id}-${index}`, message, text: block.text, sources: [] });
      }
    });
    // TypeScript does not see that the loop above sets it.
    const written = answer as Extract<Item, { type: 'answer' }> | null;
    if (written) written.sources = sourcesOf(message.content);
  }
  return items;
}

// --- The plan and the changes of a turn ---
export interface PlanStep { text: string; status: string }
export function currentPlan(messages: StoredMessage[]): PlanStep[] {
  for (const message of messages.slice(messages.findLastIndex(isQuestion) + 1).reverse()) {
    const call = message.content.findLast(block => block.type === 'tool_use' && block.name === 'update_plan');
    if (call?.type === 'tool_use' && Array.isArray(call.input?.steps)) return call.input.steps.filter(step => typeof step?.text === 'string' && step.text.trim()).map(step => ({ text: step.text, status: String(step.status) }));
  }
  return [];
}
export type FileAction = ActionOf<'file'>;
// The files that each finished turn changed, by the id of the question that started it.
export function changesByQuestion(messages: StoredMessage[], actions: ActionView[], running: boolean): Map<string, FileAction[]> {
  const starts = messages.filter(isQuestion), result = new Map<string, FileAction[]>();
  let turn = -1;
  // Both lists are in the order of time, so each is read once. A long conversation is drawn again and again while an answer is written.
  for (const action of actions) {
    while (turn + 1 < starts.length && (starts[turn + 1].created || '') <= action.created) turn++;
    if (turn < 0 || action.kind !== 'file' || action.payload.revertOf || !['completed', 'reverted'].includes(action.status)) continue;
    if (running && turn === starts.length - 1) break;
    const { id } = starts[turn], changes = result.get(id);
    if (changes) changes.push(action); else result.set(id, [action]);
  }
  return result;
}

// What a retry or an edit would throw away: messages, and changes and commands that stay on disk.
export function discarded(messages: StoredMessage[], actions: ActionView[], index: number, keepFirst: boolean) {
  const since = messages[index]?.created || '';
  return {
    messages: messages.length - index - 1,
    actions: actions.filter(action => action.created > since && ['file', 'command'].includes(action.kind) && ['completed', 'failed'].includes(action.status) && !('revertOf' in action.payload && action.payload.revertOf)).length,
    keepFirst
  };
}
