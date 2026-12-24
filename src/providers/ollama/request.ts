// Builds the body of a chat request to Ollama from a request in the app's own words.
import type { ClientTool, ContentBlock, DocumentBlock, ImageBlock } from '../../types.ts';
import { isTextList, type JsonObject } from '../../values.ts';
import type { ModelRequest } from '../contract.ts';
import { readResult } from '../tool-results.ts';

const textOf = (content: ContentBlock[]) =>
  content.flatMap(block => (block.type === 'text' && block.text.trim() ? [block.text] : [])).join('\n\n');
// Documents never get here: no model of Ollama is described as able to read them.
const pictures = (blocks: (ImageBlock | DocumentBlock)[]) => blocks.flatMap(({ type, source }) => (type === 'image' ? [source.data] : []));

// The results come first: nothing may stand between a call and its result.
function userMessages(content: ContentBlock[], tools: Map<string, string>): JsonObject[] {
  const messages: JsonObject[] = [];
  const images: string[] = [];
  for (const block of content) {
    if (block.type === 'image') images.push(...pictures([block]));
    if (block.type !== 'tool_result') continue;
    const { text, media } = readResult(block);
    messages.push({ role: 'tool', tool_call_id: block.tool_use_id, tool_name: tools.get(block.tool_use_id) ?? '', content: text });
    images.push(...pictures(media));
  }
  const text = textOf(content);
  return text || images.length ? [...messages, { role: 'user', content: text, ...(images.length ? { images } : {}) }] : messages;
}
function assistantMessages(content: ContentBlock[]): JsonObject[] {
  const text = textOf(content);
  const thinking = content.flatMap(block => (block.type === 'thinking' && block.thinking ? [block.thinking] : [])).join('\n\n');
  const calls = content.flatMap(block =>
    block.type === 'tool_use' ? [{ id: block.id, function: { name: block.name, arguments: block.input ?? {} } }] : []
  );
  if (!text && !calls.length) return [];
  return [{ role: 'assistant', content: text, ...(thinking ? { thinking } : {}), ...(calls.length ? { tool_calls: calls } : {}) }];
}
function messagesOf({ system, messages }: ModelRequest): JsonObject[] {
  const tools = new Map(
    messages.flatMap(({ content }) => content.flatMap(block => (block.type === 'tool_use' ? [[block.id, block.name] as const] : [])))
  );
  return [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...messages.flatMap(({ role, content }) => (role === 'assistant' ? assistantMessages(content) : userMessages(content, tools)))
  ];
}
const functionTool = ({ name, description, input_schema }: ClientTool): JsonObject => ({
  type: 'function',
  function: { name, description, parameters: input_schema }
});

// `picture` writes an image in another form, for the estimate of its size.
export function chatBody(request: ModelRequest, room: number, picture = (data: string) => data): JsonObject {
  const { model, maxTokens, tools = [], thinking = 'auto' } = request;
  return {
    model,
    messages: messagesOf(request).map(message =>
      isTextList(message.images) ? { ...message, images: message.images.map(picture) } : message
    ),
    ...(tools.length ? { tools: tools.map(functionTool) } : {}),
    ...(thinking === 'auto' ? {} : { think: thinking === 'off' ? false : thinking }),
    stream: true,
    // Without these two, Ollama makes room by leaving out the oldest messages, and does not say so.
    truncate: false,
    shift: false,
    options: { num_ctx: room, num_predict: maxTokens }
  };
}
