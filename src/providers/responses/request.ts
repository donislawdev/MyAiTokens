// Builds the body of a Responses API request from a request in the app's own words.
import type { ApiMessage, ClientTool, ContentBlock, DocumentBlock, ImageBlock, MediaSource, ToolResultBlock } from '../../types.ts';
import { isText, type JsonObject } from '../../values.ts';
import type { ModelRequest } from '../contract.ts';
import type { Dialect } from './dialect.ts';

const dataUrl = ({ media_type, data }: MediaSource) => `data:${media_type};base64,${data}`;
const media = (block: ImageBlock | DocumentBlock): JsonObject =>
  block.type === 'image'
    ? { type: 'input_image', image_url: dataUrl(block.source) }
    : { type: 'input_file', filename: block.title || 'document.pdf', file_data: dataUrl(block.source) };
// An API refuses an empty text. Every other kind of block in a message of the user has a place of its own.
const parts = (blocks: ContentBlock[]) =>
  blocks.flatMap((block): JsonObject[] => {
    if (block.type === 'text') return block.text.trim() ? [{ type: 'input_text', text: block.text }] : [];
    return block.type === 'image' || block.type === 'document' ? [media(block)] : [];
  });

// The API has no field that says that a tool failed.
const failed = '[The tool reported an error]';
function result({ tool_use_id, content, is_error }: ToolResultBlock, mediaInside: boolean): { item: JsonObject; after: JsonObject[] } {
  const blocks: ContentBlock[] = isText(content) ? [{ type: 'text', text: content }] : content;
  const shown = blocks.filter(block => block.type === 'image' || block.type === 'document');
  const all: ContentBlock[] = [...(is_error ? [{ type: 'text' as const, text: failed }] : []), ...blocks];
  const inside = mediaInside && shown.length > 0;
  const output = inside ? parts(all) : all.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n');
  return { item: { type: 'function_call_output', call_id: tool_use_id, output }, after: inside ? [] : parts(shown) };
}
// The results come first: nothing may stand between a call and its result.
function userItems(content: ContentBlock[], { mediaInResults }: Dialect): JsonObject[] {
  const results = content.flatMap(block => (block.type === 'tool_result' ? [result(block, mediaInResults)] : []));
  const message = [...results.flatMap(({ after }) => after), ...parts(content)];
  return [...results.map(({ item }) => item), ...(message.length ? [{ role: 'user', content: message }] : [])];
}

function answerItems(block: ContentBlock, id: string): JsonObject[] {
  if ('native' in block && block.native?.provider === id) return [block.native.item];
  if (block.type === 'text' && block.text.trim()) return [{ role: 'assistant', content: block.text }];
  if (block.type === 'tool_use') {
    return [{ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input) }];
  }
  // Reasoning and web searches mean something only in the form in which the API sent them.
  return [];
}
const isReasoning = ({ type }: JsonObject) => type === 'reasoning';

function inputItems(
  { system, messages }: Pick<ModelRequest, 'system' | 'messages'>,
  dialect: Dialect,
  missingReasoning?: string
): JsonObject[] {
  const answer = ({ content }: ApiMessage) => {
    const items = content.flatMap(block => answerItems(block, dialect.id));
    const incomplete = missingReasoning && items.length > 0 && !items.some(isReasoning);
    return incomplete
      ? [{ type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: missingReasoning }] }, ...items]
      : items;
  };
  return [
    ...(system ? [{ role: dialect.systemRole, content: system }] : []),
    ...messages.flatMap(message => (message.role === 'assistant' ? answer(message) : userItems(message.content, dialect)))
  ];
}

// `strict` has to be said: without it, an API may rewrite the schema, and then makes the model fill in every optional field.
const functionTool = ({ name, description, input_schema }: ClientTool): JsonObject => ({
  type: 'function',
  name,
  description,
  parameters: input_schema,
  strict: false
});

export function responsesBody(request: ModelRequest, dialect: Dialect): JsonObject {
  const { model, maxTokens, web, thinking: level = 'auto', showReasoning } = request;
  const tools = [...(request.tools ?? []).map(functionTool), ...(web ? dialect.webTools(model, web) : [])];
  const reasoning = {
    ...(level === 'auto' ? {} : { effort: level === 'off' ? 'none' : level }),
    ...(showReasoning && level !== 'off' ? { summary: 'auto' } : {})
  };
  return {
    model,
    input: inputItems(request, dialect, tools.length && level !== 'off' ? dialect.missingReasoning : undefined),
    ...(tools.length ? { tools } : {}),
    ...(Object.keys(reasoning).length ? { reasoning } : {}),
    max_output_tokens: maxTokens,
    // Nothing is kept at the provider: every request carries the whole conversation.
    store: false,
    stream: true,
    ...dialect.fields(request)
  };
}
// Counting takes only what the model gets to read.
export function countBody(request: ModelRequest, dialect: Dialect): JsonObject {
  const { model, input, tools, reasoning } = responsesBody(request, dialect);
  return { model, input, ...(tools ? { tools } : {}), ...(reasoning ? { reasoning } : {}) };
}
