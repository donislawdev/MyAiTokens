// About how many tokens an answer has so far. An API says so only when a request ends, so until then the number is estimated from what
// has arrived: the characters, and for reasoning also the reports some APIs send while the model shows nothing.
import type { StreamHandlers } from '../providers/contract.ts';

const charactersPerToken = 3.5;

export class OutputMeter {
  private written = 0;
  private shownReasoning = 0;
  private reportedReasoning = 0;

  // What the user sees of the reasoning is a summary, so the two figures describe the same tokens and the larger one counts.
  get tokens(): number {
    return (
      Math.round(this.written / charactersPerToken) + Math.max(Math.round(this.shownReasoning / charactersPerToken), this.reportedReasoning)
    );
  }

  // Counts everything that passes through to `handlers`.
  watch(handlers: StreamHandlers): StreamHandlers {
    return {
      ...handlers,
      text: text => {
        this.written += text.length;
        handlers.text?.(text);
      },
      thinking: text => {
        this.shownReasoning += text.length;
        handlers.thinking?.(text);
      },
      thinkingTokens: tokens => {
        this.reportedReasoning += Math.max(0, tokens);
        handlers.thinkingTokens?.(tokens);
      },
      toolCall: (name, characters) => {
        this.written += characters;
        handlers.toolCall?.(name, characters);
      }
    };
  }
}
