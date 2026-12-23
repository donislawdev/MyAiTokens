// How much a model thinks before it answers, and which earlier reasoning may be sent back to it.
import type { ModelAccess, ReasoningScope } from '../providers/contract.ts';
import type { Store } from '../data/store.ts';
import type { ApiMessage, ClientTool, ContentBlock, HistoryMessage, ModelInfo, RedactedThinkingBlock, Session, Settings, ThinkingBlock, ThinkingLevel, ThinkingSupport } from '../types.ts';
import { isInteger } from '../values.ts';

// The settings one conversation runs with. The thinking level is shared by all conversations, so a conversation
// falls back to Auto when its model lacks the level (the browser shows Auto too); it never blocks a message.
export function sessionSettings(store: Pick<Store, 'settingsFor'>, session: Pick<Session, 'model'>, models: Pick<ModelAccess, 'describe'>): Settings {
  const settings = store.settingsFor(session);
  return models.describe(settings.model).thinking.levels.includes(settings.thinkingLevel) ? settings : { ...settings, thinkingLevel: 'auto' };
}

// The output limit a request really uses: the model's own cap wins over a higher global setting, so a model with a lower cap
// is not sent a value it would refuse, and the spending allowance is not inflated.
export function outputLimit(settings: Pick<Settings, 'maxTokens'>, { maxOutput }: Pick<ModelInfo, 'maxOutput'>): number {
  return isInteger(maxOutput) && maxOutput > 0 ? Math.min(settings.maxTokens, maxOutput) : settings.maxTokens;
}

// Throws, with what the user can change, when a model cannot be asked to think this much.
export function checkThinking(settings: Pick<Settings, 'maxTokens' | 'thinkingLevel'>, model: ModelInfo) {
  const level = settings.thinkingLevel || 'auto', { levels, minimumOutput = 0 } = model.thinking;
  if (!levels.includes(level)) throw new Error(`Thinking level "${level}" is not supported by this model. Choose Auto or another supported level.`);
  if (level !== 'auto' && level !== 'off' && outputLimit(settings, model) <= minimumOutput) throw new Error(`Manual thinking requires Maximum output tokens to be greater than ${minimumOutput.toLocaleString('en-US')}. Increase it in Settings.`);
}

// For work that needs little reasoning, such as a summary. The newest models cannot be told not to think at all.
export const leastThinking = ({ levels }: ThinkingSupport): ThinkingLevel => (['off', 'between_tools', 'minimal', 'low'] as const).find(level => levels.includes(level)) ?? 'auto';

export const isThinkingBlock = (block: ContentBlock | undefined): block is ThinkingBlock | RedactedThinkingBlock => block?.type === 'thinking' || block?.type === 'redacted_thinking';
// An answer without its reasoning. What is left loses its original form: some APIs refuse the parts of an answer that came with reasoning
// when that is missing. The provider then writes them again from what the app knows about them.
export function withoutThinking(content: ContentBlock[]): ContentBlock[] {
  return content.filter(block => !isThinkingBlock(block)).map(block => {
    if (!('native' in block)) return block;
    const { native, ...rest } = block;
    return rest;
  });
}

// Some providers sign reasoning together with everything in front of it. If that changes (a compaction replaced it with a summary,
// an attachment was removed, the model was switched), the API refuses the request, so the reasoning has to be left out.

// Leaves out the reasoning of finished turns. It is never required there: the API only insists on the thinking blocks of the
// turn in progress (a tool call and its result), and those were created against the current prefix. Changes `messages` in
// place and reports whether anything was removed.
export function dropEarlierThinking(messages: ApiMessage[]): boolean {
  let current = 0;
  messages.forEach((message, index) => {
    if (message.role === 'user' && message.content.some(block => block.type === 'text') && !message.content.some(block => block.type === 'tool_result')) current = index;
  });
  let removed = false;
  for (let index = 0; index < current; index++) {
    const message = messages[index];
    if (message.role !== 'assistant' || !message.content.some(isThinkingBlock)) continue;
    messages[index] = { ...message, content: withoutThinking(message.content) };
    removed = true;
  }
  for (let index = messages.length - 1; index >= 0; index--) if (!messages[index].content.length) messages.splice(index, 1);
  return removed;
}

// Leaves out all reasoning, including the turn in progress. A signature is also bound to the tool list the block was written with,
// so once that list changes (web access was just allowed, which swaps one tool for another) no earlier reasoning is valid any more,
// and the turn in progress cannot be spared. Changes `messages` in place and reports whether anything was removed.
export function dropAllThinking(messages: ApiMessage[]): boolean {
  let removed = false;
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || !message.content.some(isThinkingBlock)) return;
    messages[index] = { ...message, content: withoutThinking(message.content) };
    removed = true;
  });
  for (let index = messages.length - 1; index >= 0; index--) if (!messages[index].content.length) messages.splice(index, 1);
  return removed;
}

// What a signature depends on, as far as this app can tell: the model and the tool list the request was sent with.
// Every assistant message is stored with it, so reasoning that no longer fits is left out before a request is sent.
// The two web tools at the end are how it has always been stored; a different text would throw away the reasoning of every saved conversation.
export const writtenBy = ({ ctx = '' }: Pick<HistoryMessage, 'ctx'>) => ctx.split('|')[0];
export const reasoningContext = (model: string, tools: Pick<ClientTool, 'name'>[], web = false) => `${model}|${[...tools.map(tool => tool.name), ...(web ? ['web_search', 'web_fetch'] : [])].join(',')}`;

// A request the model declined leaves a message that tells the user so. It says nothing to a model: another one might only take it as
// a reason to decline as well. So it is marked here and never sent. `stay`: another model would not help, so the page does not offer one.
export const declinedContext = (context: string, stay = false) => `${context}${stay ? '|stay' : ''}|declined`;
export const isDeclined = ({ ctx = '' }: Pick<HistoryMessage, 'ctx'>) => ctx.endsWith('|declined');

// The API refused the reasoning of this message once, so it is not sent again (see Store.markReasoningStale).
const isStale = (ctx: string) => ctx === 'stale' || ctx.endsWith('|stale');

// Leaves out the reasoning that does not fit the next request, by what it depends on at this provider (or because the API refused it).
// Messages without a record (older versions, some imports) are kept; the retry in the agent still covers them.
export function dropMismatchedThinking(messages: HistoryMessage[], context: string, scope: ReasoningScope): boolean {
  const fits = (ctx: string) => !isStale(ctx) && (scope === 'provider' || (scope === 'model' ? writtenBy({ ctx }) === writtenBy({ ctx: context }) : ctx === context));
  let removed = false;
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || !message.ctx || fits(message.ctx) || !message.content.some(isThinkingBlock)) return;
    messages[index] = { ...message, content: withoutThinking(message.content) };
    removed = true;
  });
  for (let index = messages.length - 1; index >= 0; index--) if (!messages[index].content.length) messages.splice(index, 1);
  return removed;
}

// Copies of the messages, without empty ones, which no API accepts. The id and context stay on the copy for the agent's bookkeeping; they
// are removed before a request is sent.
export const replayMessages = (messages: HistoryMessage[]): HistoryMessage[] => messages.flatMap(({ role, content, id, ctx }) =>
  content.length ? [{ role, content: [...content], ...(id ? { id } : {}), ...(ctx ? { ctx } : {}) }] : []);
