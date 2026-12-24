// Puts an answer of Ollama together from the pieces of its stream.
import { randomUUID } from 'node:crypto';
import type { ContentBlock, MessageResult, StopReason, ToolUseBlock, Usage } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import { readArguments } from '../answer-parts.ts';
import type { StreamHandlers } from '../contract.ts';
import { ProviderError } from '../errors.ts';

function readUsage(end: JsonObject): Usage {
  const read = asCount(end.prompt_eval_cached_count);
  return {
    input_tokens: Math.max(0, asCount(end.prompt_eval_count) - read),
    output_tokens: asCount(end.eval_count),
    ...(read ? { cache_read_input_tokens: read } : {})
  };
}

export class Answer {
  private readonly handlers: StreamHandlers;
  private readonly maxTokens: number;
  private thinking = '';
  private text = '';
  private readonly calls: ToolUseBlock[] = [];
  private readonly discarded: string[] = [];
  private end: JsonObject | null = null;
  constructor(handlers: StreamHandlers, maxTokens: number) {
    this.handlers = handlers;
    this.maxTokens = maxTokens;
  }

  add(piece: JsonObject) {
    const { content, thinking, tool_calls } = asObject(piece.message);
    if (isText(thinking) && thinking) {
      if (!this.thinking) this.handlers.thinking?.('');
      this.thinking += thinking;
      this.handlers.thinking?.(thinking);
    }
    if (isText(content) && content) {
      this.text += content;
      this.handlers.text?.(content);
    }
    for (const call of asObjects(tool_calls)) this.call(call);
    if (piece.done !== true) return;
    this.end = piece;
    this.handlers.usage?.(readUsage(piece));
  }
  // A call arrives in one piece, when the model has finished writing it.
  private call({ id, function: called }: JsonObject) {
    const { name, arguments: written } = asObject(called);
    const input = isObject(written) ? written : readArguments(asText(written));
    if (!isText(name) || !name || !input) {
      this.discarded.push(asText(name) || 'tool');
      return;
    }
    this.handlers.toolCall?.(name, JSON.stringify(input).length);
    this.calls.push({ type: 'tool_use', id: asText(id) || `call_${randomUUID()}`, name, input });
  }

  result(): MessageResult {
    const { end, thinking, text, calls, discarded } = this;
    if (!end) throw new ProviderError('Ollama stopped before the answer was complete.', { kind: 'network' });
    const content: ContentBlock[] = [
      ...(thinking ? [{ type: 'thinking' as const, thinking }] : []),
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
      ...calls
    ];
    return { content, usage: readUsage(end), stop_reason: this.reason(end), ...(discarded.length ? { discarded } : {}) };
  }
  private reason({ done_reason, eval_count }: JsonObject): StopReason | null {
    // Both limits have the same name there. An answer that is shorter than it may be ran out of room.
    if (done_reason === 'length') return asCount(eval_count) >= this.maxTokens ? 'max_tokens' : 'context_full';
    if (done_reason !== 'stop') return null;
    return this.calls.length || this.discarded.length ? 'tool_use' : 'end_turn';
  }
}
