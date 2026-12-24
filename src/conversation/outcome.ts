// What an answer is worth. A model can turn a request down, run out of room, or be cut off, and what it had written by then can
// look like a normal answer, tool calls included. Everything that asks a model reads the answer through here: a conversation, the
// explorer, a summary, and a batch.
import type { ContentBlock, MessageResult, ToolUseBlock } from '../types.ts';

export interface Outcome {
  // 'cut': what is there is real, but the end is missing. 'discarded': none of it may be shown as an answer.
  state: 'complete' | 'cut' | 'discarded';
  // What may be kept, without the tool calls that may not run.
  content: ContentBlock[];
  // The tool calls that may run.
  calls: ToolUseBlock[];
  // The names of the calls that were left out: cut off, or part of an answer that must not be acted on.
  dropped: string[];
  text: string;
  // What is wrong with the answer, and what the user can do about it in a conversation. Both are empty for a complete one.
  problem: string;
  advice: string;
  // Whether another model is likely to do better.
  switchHelps: boolean;
}

const about = (problem: string, advice: string) => ({ problem, advice });

function outOfRoom(assistant: string, text: string, lostCalls: boolean) {
  if (lostCalls) {
    return about(
      `The output token limit was reached while ${assistant} was writing a tool call, so that call was discarded and nothing was run.`,
      'Raise Maximum output tokens in Settings, or ask for a smaller step.'
    );
  }
  if (text) {
    return about(
      'The output token limit was reached, so the answer is cut off.',
      `Thinking and the answer share this limit. Ask ${assistant} to continue, or raise Maximum output tokens in Settings.`
    );
  }
  return about(
    `The output token limit was reached before ${assistant} produced an answer.`,
    'Thinking also uses this limit. Raise Maximum output tokens in Settings, or choose a lower thinking level.'
  );
}

// A model that finishes may still have left something out, and the smaller it is, the more often.
function explainComplete(ending: MessageResult['stop_reason'], assistant: string, text: string, lost: boolean) {
  if (lost) return about(`A tool call from ${assistant} was incomplete, so it was discarded and nothing was run.`, '');
  if (text || ending !== 'end_turn') return about('', '');
  return about(`${assistant} finished without writing an answer.`, 'Press Retry, ask it to go on, or choose another model.');
}
function explain(
  { stop_reason, refusal }: MessageResult,
  assistant: string,
  text: string,
  dropped: string[]
): Pick<Outcome, 'state' | 'problem' | 'advice'> {
  const lost = dropped.length > 0;
  switch (stop_reason) {
    case 'refusal':
      return {
        state: 'discarded',
        ...about(
          `${assistant} declined this request${refusal?.explanation ? `. The reason given: ${refusal.explanation}` : ' and gave no reason.'}`,
          refusal?.rephrase
            ? "This usually happens when a message asks for the model's own reasoning. Edit your message to ask for a short explanation instead."
            : 'The same model usually declines the same conversation again. Ask another model, or edit your message.'
        )
      };
    case 'invalid':
      return {
        state: 'discarded',
        ...about(`${assistant}'s answer did not have the required form, so it was discarded and nothing was run.`, 'Press Try again.')
      };
    case 'context_full':
      return {
        state: 'cut',
        ...about(
          `The conversation has filled the model's context window, so the answer is cut off${lost ? ' and its tool calls were not run' : ''}.`,
          'Press Compact to summarize the older messages, or continue in a new conversation.'
        )
      };
    case 'max_tokens':
      return {
        state: 'cut',
        ...outOfRoom(assistant, text, lost)
      };
    case null:
      return {
        state: 'cut',
        ...about(
          `The answer ended for a reason that this version of the app does not know, so it may be incomplete${lost ? ' and its tool calls were not run' : ''}.`,
          ''
        )
      };
    default:
      return { state: 'complete', ...explainComplete(stop_reason, assistant, text, lost) };
  }
}

export function readOutcome(result: MessageResult, assistant: string): Outcome {
  // A call that was finished before the output limit is as good as any other. After every other ending, a call is not one the model
  // still stands behind: a refusal, for example, can follow a complete call.
  const { stop_reason, discarded = [] } = result;
  const runs = stop_reason === 'tool_use' || stop_reason === 'max_tokens';
  const found = result.content.filter(block => block.type === 'tool_use');
  const content = runs ? result.content : result.content.filter(block => block.type !== 'tool_use');
  const dropped = runs ? discarded : [...found.map(call => call.name), ...discarded];
  const text = content
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim();
  const { state, problem, advice } = explain(result, assistant, text, dropped);
  const switchHelps = stop_reason === 'refusal' && !result.refusal?.rephrase;
  return state === 'discarded'
    ? { state, content: [], calls: [], dropped, text: '', problem, advice, switchHelps }
    : { state, content, calls: runs ? found : [], dropped, text, problem, advice, switchHelps };
}
