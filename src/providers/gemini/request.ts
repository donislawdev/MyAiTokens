// Builds the body of an Interactions API request from a request in the app's own words. A conversation is a list of steps there.
import type { ApiMessage, ContentBlock, DocumentBlock, ImageBlock, ToolResultBlock } from '../../types.ts';
import { isText, type JsonObject } from '../../values.ts';
import type { ModelRequest } from '../contract.ts';
import { isGemini4 } from './models.ts';

const media = ({ type, source: { data, media_type } }: ImageBlock | DocumentBlock): JsonObject => ({ type, data, mime_type: media_type });
const parts = (blocks: ContentBlock[]) =>
  blocks.flatMap((block): JsonObject[] => {
    if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : [];
    return block.type === 'image' || block.type === 'document' ? [media(block)] : [];
  });

function result({ tool_use_id, content, is_error }: ToolResultBlock, names: Map<string, string>): JsonObject {
  const shown = parts(isText(content) ? [{ type: 'text', text: content }] : content);
  return {
    type: 'function_result',
    call_id: tool_use_id,
    name: names.get(tool_use_id) ?? 'tool',
    ...(is_error ? { is_error: true } : {}),
    result: shown.length ? shown : [{ type: 'text', text: '(no output)' }]
  };
}
function answerSteps(block: ContentBlock): JsonObject[] {
  if ('native' in block && block.native?.provider === 'gemini') return [block.native.item];
  if (block.type === 'text' && block.text.trim()) return [{ type: 'model_output', content: [{ type: 'text', text: block.text }] }];
  if (block.type === 'tool_use') return [{ type: 'function_call', id: block.id, name: block.name, arguments: block.input }];
  // Reasoning and web searches mean something only in the form in which the API sent them.
  return [];
}
function steps(messages: ApiMessage[]): JsonObject[] {
  const names = new Map<string, string>();
  return messages.flatMap(({ role, content }) => {
    if (role === 'assistant') {
      for (const block of content) if (block.type === 'tool_use') names.set(block.id, block.name);
      return content.flatMap(answerSteps);
    }
    // The results come first: nothing may stand between a call and its result.
    const results = content.flatMap(block => (block.type === 'tool_result' ? [result(block, names)] : []));
    const message = parts(content);
    return [...results, ...(message.length ? [{ type: 'user_input', content: message }] : [])];
  });
}

export function interactionBody({
  model,
  system,
  messages,
  tools = [],
  maxTokens,
  web,
  thinking = 'auto',
  showReasoning,
  cache = 'off'
}: ModelRequest): JsonObject {
  // Nothing in this API limits how much a model searches, so the limits of `web` only decide how much money is set aside.
  const offered = [
    ...tools.map(({ name, description, input_schema }) => ({ type: 'function', name, description, parameters: input_schema })),
    ...(web ? [{ type: 'google_search' }, { type: 'url_context' }] : [])
  ];
  return {
    model,
    input: steps(messages),
    ...(system ? { system_instruction: system } : {}),
    ...(offered.length ? { tools: offered } : {}),
    generation_config: {
      max_output_tokens: maxTokens,
      ...(thinking === 'auto' ? {} : { thinking_level: thinking }),
      ...(showReasoning ? { thinking_summaries: 'auto' } : {})
    },
    // Saving the beginning of a request can cost extra, so it is turned off for one that is never repeated.
    ...(cache === 'off' && isGemini4(model) ? { cache_control: { mode: 'off' } } : {}),
    // Nothing is kept at the provider: every request carries the whole conversation.
    store: false,
    stream: true
  };
}
