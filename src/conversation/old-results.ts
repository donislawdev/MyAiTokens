// Keeps requests small. Every step of a Code turn resends everything the earlier steps read, so large results of tools (file contents, search
// results, images) give way to a one-line note that says what they were. The model can read a file again when it needs it. Only the request
// changes. Stored messages stay as they are.
import type { ApiMessage, ContentBlock, HistoryMessage, ModelInfo, ToolResultBlock, ToolUseBlock } from '../types.ts';
import { clip, turnStarts } from './context.ts';
import { counted } from '../values.ts';

// What the user decided and what the model planned cannot be read again, so these results stay.
export const keptResults = ['update_plan', 'ask_user', 'remember', 'request_folder_access', 'request_web_access'];

// How many pictures and documents a result has, and how many characters of text.
function extentOf(content: ToolResultBlock['content']): { media: number; size: number } {
  if (typeof content === 'string') return { media: 0, size: content.length };
  if (!Array.isArray(content)) return { media: 0, size: 0 };
  return {
    media: content.filter(item => item?.type === 'image' || item?.type === 'document').length,
    size: content.reduce((sum, item) => sum + (item?.type === 'text' ? item.text.length : 0), 0)
  };
}
const smallest = 1500;
// About how many tokens a character of text and a picture take, the same as in the estimate for the providers that cannot count.
const tokensPerCharacter = 1 / 3;
const tokensPerPicture = 2000;

function callsIn(messages: ApiMessage[]): Map<string, ToolUseBlock> {
  return new Map(
    messages.flatMap(({ content }) => content.flatMap(block => (block.type === 'tool_use' ? [[block.id, block] as const] : [])))
  );
}
// Puts a note in the place of every large result for which `goes` says so. Returns how many there were.
function leaveOut(
  history: ApiMessage[],
  until: number,
  minChars: number,
  goes: (block: ToolResultBlock, call: ToolUseBlock | undefined, tokens: number) => boolean
): number {
  const calls = callsIn(history.slice(0, until));
  let count = 0;
  for (let index = 0; index < until; index++) {
    const message = history[index];
    if (message.role !== 'user' || !message.content.some(block => block.type === 'tool_result')) continue;
    const content = message.content.map((block): ContentBlock => {
      if (block.type !== 'tool_result') return block;
      const { media, size } = extentOf(block.content);
      const call = calls.get(block.tool_use_id);
      if ((!media && size <= minChars) || !goes(block, call, size * tokensPerCharacter + media * tokensPerPicture)) return block;
      const what = call ? `${call.name} ${clip(JSON.stringify(call.input ?? {}), 200)}` : 'a tool';
      const extent = media ? counted(media, 'image/PDF file') : `${size.toLocaleString('en-US')} characters`;
      count++;
      return {
        ...block,
        content: `[Earlier result of ${what} (${extent}) was removed from this request to save tokens. Run the tool again if you need it.]`
      };
    });
    history[index] = { ...message, content };
  }
  return count;
}

// Once a turn is finished, later turns do not pay for its results again. The rule depends only on which turns are finished, so it is the same
// for every step of a turn and the prompt cache stays valid.
export function pruneOldResults(history: HistoryMessage[], { minChars = smallest } = {}): number {
  const current = turnStarts(history).at(-1) ?? -1;
  return leaveOut(history, current, minChars, block => !block.is_error);
}

// A request that fills more than the first share of what the model can read loses its oldest results until it is down to the second one. The
// distance between the two keeps this from happening again at every step.
const full = 0.9;
const enough = 0.6;
type Window = Pick<ModelInfo, 'maxInput'>;
export function makeRoom(history: ApiMessage[], tokens: number, { maxInput }: Window): number {
  if (!maxInput || tokens <= maxInput * full) return 0;
  let surplus = tokens - maxInput * enough;
  // The model has not seen the results of its last step yet.
  const last = history.findLastIndex(({ content }) => content.some(block => block.type === 'tool_result'));
  return leaveOut(history, last, smallest, (_block, call, size) => {
    if (surplus <= 0 || (call && keptResults.includes(call.name))) return false;
    surplus -= size;
    return true;
  });
}

// One result may take a quarter of what the model can read, and never more than `most` characters.
export function fitResult(text: string, { maxInput }: Window, most: number): string {
  const limit = maxInput ? Math.min(most, Math.floor(maxInput / 4 / tokensPerCharacter)) : most;
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[Cut off here: this result has ${text.length.toLocaleString('en-US')} characters, and only the first ${limit.toLocaleString('en-US')} fit. Ask for a smaller part, for example a range of lines.]`;
}
