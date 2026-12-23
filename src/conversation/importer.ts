// Validates and cleans a conversation export before it is stored. The file is untrusted input:
// only known block types are kept, attachment data is never imported, and ids are regenerated.
import { isModelName } from '../providers/registry.ts';
import { cleanTags } from './tags.ts';
import type { AttachmentBlock, ContentBlock, RequestContext, Mode, Role, ToolResultPart } from '../types.ts';
import { isObject, isText, type JsonObject } from '../values.ts';
import { turnStarts } from './context.ts';

// The export holds a placeholder, not the file. Without a blob id the app shows the name and tells the model the file is gone.
const cleanAttachment = (block: JsonObject): AttachmentBlock => ({ type: 'attachment', kind: block.kind === 'pdf' ? 'pdf' : 'image', name: String(block.name ?? 'file').slice(0, 200), media_type: typeof block.media_type === 'string' ? block.media_type.slice(0, 100) : '', blob: '' });

// A tool result may hold text and attachment placeholders (an image read from the project). Nothing else is kept, and blob ids are never trusted.
function cleanResult(content: unknown): string | ToolResultPart[] {
  if (isText(content)) return content;
  if (!Array.isArray(content)) return '';
  return content.filter((item): item is JsonObject => isObject(item) && (item.type === 'attachment' || (item.type === 'text' && isText(item.text))))
    .map((item): ToolResultPart => item.type === 'attachment' ? cleanAttachment(item) : { type: 'text', text: String(item.text) }).slice(0, 50);
}

// What each kind of block must have for the rest of the app to read it, and who can have written it. The API refuses a conversation
// with a malformed block, so letting one in would leave a conversation that opens but can never be continued.
const isId = (value: unknown): value is string => isText(value) && /^[\w-]{1,200}$/.test(value);
const isPart = (value: unknown): value is JsonObject => isObject(value) && isText(value.type);
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || value === null || check(value);
const titled = (value: JsonObject) => optional(value.url, isText) && optional(value.title, isText);
const blocks: Record<string, { name: string; from?: Role; valid(block: JsonObject): boolean }> = {
  text: { name: 'text', valid: block => isText(block.text) && optional(block.citations, value => Array.isArray(value) && value.every(item => isPart(item) && titled(item))) },
  attachment: { name: 'attachment', from: 'user', valid: () => true },
  thinking: { name: 'reasoning', from: 'assistant', valid: block => isText(block.thinking) && optional(block.signature, isText) },
  redacted_thinking: { name: 'reasoning', from: 'assistant', valid: block => optional(block.data, isText) },
  tool_use: { name: 'tool call', from: 'assistant', valid: block => isId(block.id) && isId(block.name) && isObject(block.input) },
  tool_result: { name: 'tool result', from: 'user', valid: block => isId(block.tool_use_id) },
  server_tool_use: { name: 'web request', from: 'assistant', valid: block => isId(block.id) && isId(block.name) && optional(block.input, isObject) },
  web_search_tool_result: { name: 'web search result', from: 'assistant', valid: ({ tool_use_id, content }) => isId(tool_use_id) && (Array.isArray(content) ? content.every(item => isPart(item) && titled(item)) : isPart(content)) },
  web_fetch_tool_result: { name: 'web page', from: 'assistant', valid: ({ tool_use_id, content }) => isId(tool_use_id) && isPart(content) && titled(content) && optional(content.content, value => isObject(value) && titled(value)) }
};

function cleanBlock(block: unknown, role: Role, number: number): ContentBlock {
  const kind = isObject(block) && isText(block.type) && Object.hasOwn(blocks, block.type) ? blocks[block.type] : null;
  if (!kind || !isObject(block)) throw new Error(`Message ${number} contains a block this app does not understand.`);
  if ((kind.from && kind.from !== role) || !kind.valid(block)) throw new Error(`Message ${number} has a malformed ${kind.name}.`);
  if (block.type === 'attachment') return cleanAttachment(block);
  if (block.type === 'tool_result') return { type: 'tool_result', tool_use_id: String(block.tool_use_id), content: cleanResult(block.content), ...(block.is_error === true ? { is_error: true } : {}) };
  // The rest goes back to the provider as it came from it, except for its original form: that would be text for the model that the person who
  // opens the file never gets to see.
  const { native, ...rest } = block;
  return rest as unknown as ContentBlock;
}

// Which model wrote an answer decides what of it can be sent to which provider (see replay.ts), so it is kept when it has the right form
// (see reasoningContext). Only an answer that is nothing but text can be one that a model declined to give: it is not sent to a model.
function cleanWriter(ctx: unknown, role: Role, content: ContentBlock[]): string {
  const [, model, declined] = role === 'assistant' && isText(ctx) && /^([^|]{1,200})\|[\w,-]{0,4000}((?:\|stay)?\|declined)?$/.exec(ctx) || [];
  return isText(ctx) && isModelName(model) && (!declined || content.every(block => block.type === 'text')) ? ctx : '';
}

// A tool result answers a call in the message right before it, and no call is answered or named twice. When some results are missing from
// the user's message, the store adds ones that say so.
function checkToolPairs(messages: { role: Role; content: ContentBlock[] }[]) {
  const named = new Set<string>();
  messages.forEach(({ role, content }, index) => {
    const open = new Set(messages[index - 1]?.content.flatMap(block => block.type === 'tool_use' ? [block.id] : []));
    if (open.size && role === 'assistant') throw new Error(`Message ${index + 1} should hold the result of a tool call, but it is an answer.`);
    for (const block of content) {
      if (block.type === 'tool_result' && !open.delete(block.tool_use_id)) throw new Error(`Message ${index + 1} has a tool result that belongs to no tool call.`);
      if (block.type !== 'tool_use' && block.type !== 'server_tool_use') continue;
      if (named.has(block.id)) throw new Error(`Message ${index + 1} uses the id of an earlier tool call.`);
      named.add(block.id);
    }
  });
}

// A Code conversation's saved instructions end with the workspace path. When the export is opened on another folder (the person changed
// "repo" in the file, or the folder is spelled differently here), the model must be told the folder that is really used.
export function retargetContext(context: RequestContext | null, repo: string): RequestContext | null {
  if (!context || typeof context.system !== 'string' || !repo) return context;
  return { ...context, system: context.system.replace(/(The workspace path is: )[^\n]*/, (_match, label: string) => `${label}${repo}`) };
}

export interface ImportedConversation {
  title: string; mode: Mode; repo: string; tags: string[]; model: string; instructions: string;
  messages: { role: Role; content: ContentBlock[]; created: string; ctx: string }[]; context: RequestContext | null; compaction: { summary: string; fromIndex: number } | null;
}

// Returns what saveImport expects. `toolNames` lists the tools this app can offer; an export whose saved
// instructions mention anything else gets fresh instructions instead of the saved snapshot.
export function validateImport(data: unknown, toolNames: string[] = []): ImportedConversation {
  if (!isObject(data) || !isObject(data.session) || !Array.isArray(data.messages)) throw new Error('This file is not a conversation exported from this app.');
  const { session } = data, { mode } = session;
  if (mode !== 'chat' && mode !== 'code') throw new Error('The export has an unknown conversation mode.');
  const repo = mode === 'code' && typeof session.repo === 'string' ? session.repo : '';
  if (mode === 'code' && !repo) throw new Error('The export is a Code conversation without a project folder.');
  if (!data.messages.length || data.messages.length > 5000) throw new Error('The export must contain between 1 and 5,000 messages.');
  const messages = data.messages.map((message: unknown, index) => {
    if (!isObject(message) || (message.role !== 'user' && message.role !== 'assistant') || !Array.isArray(message.content) || !message.content.length || message.content.length > 500) throw new Error(`Message ${index + 1} is malformed.`);
    const created = typeof message.created === 'string' && !Number.isNaN(Date.parse(message.created)) ? new Date(message.created).toISOString() : new Date().toISOString();
    const role: Role = message.role, content = message.content.map(block => cleanBlock(block, role, index + 1));
    return { oldId: typeof message.id === 'string' ? message.id : '', role, content, created, ctx: cleanWriter(message.ctx, role, content) };
  });
  checkToolPairs(messages);
  const title = typeof session.title === 'string' && session.title.trim() ? session.title.trim().replace(/\s+/g, ' ').slice(0, 120) : 'Imported conversation';
  const instructions = typeof session.instructions === 'string' ? session.instructions.slice(0, 16000) : '';
  const model = isModelName(session.model) ? session.model : '';
  let context: RequestContext | null = null;
  const saved = data.context;
  if (isObject(saved) && typeof saved.system === 'string' && saved.system.length <= 60000) {
    const names = new Set([...toolNames, 'request_web_access']);
    const tools = saved.tools;
    if (tools === undefined || (Array.isArray(tools) && tools.length <= 30 && tools.every(tool => isObject(tool) && names.has(String(tool.name)) && isObject(tool.input_schema)))) context = { system: saved.system, ...(tools ? { tools } : {}) };
  }
  let compaction: ImportedConversation['compaction'] = null;
  const earlier = data.compaction;
  if (isObject(earlier) && typeof earlier.summary === 'string' && earlier.summary.length <= 200000) {
    const fromIndex = messages.findIndex(message => message.oldId && message.oldId === earlier.from_id);
    // Starting anywhere else could separate a tool call from its result. Without the summary, the whole conversation is sent.
    if (turnStarts(messages).includes(fromIndex)) compaction = { summary: earlier.summary, fromIndex };
  }
  return { title, mode, repo, tags: cleanTags(session.tags), model, instructions,
    messages: messages.map(({ role, content, created, ctx }) => ({ role, content, created, ctx })), context, compaction };
}
