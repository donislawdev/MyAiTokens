// Builds the body of a Messages API request from a request in the app's own words.
import type { ApiMessage, CacheMode, ClientTool, ContentBlock, Effort } from '../../types.ts';
import type { ModelRequest, WebLimits } from '../contract.ts';
import { needsBudget, thinksUnasked } from './models.ts';

interface CacheControl {
  type: 'ephemeral';
  ttl?: '1h';
}
interface ThinkingConfig {
  type: 'adaptive' | 'enabled' | 'disabled' | 'between_tools';
  budget_tokens?: number;
  display?: 'summarized';
  block_binding?: { prefix_mismatch_behavior: 'drop_block' };
}
interface WebTool {
  type: string;
  name: string;
  max_uses: number;
  max_content_tokens?: number;
}
export interface MessageBody {
  model: string;
  max_tokens: number;
  system?: string | { type: 'text'; text: string; cache_control: CacheControl }[];
  tools?: (ClientTool | WebTool)[];
  messages: ApiMessage[];
  thinking?: ThinkingConfig;
  output_config?: { effort: Effort };
  context_management?: { edits: Record<string, unknown>[] };
  stream?: true;
}

// Features that must be named in the anthropic-beta header of every request that uses them.
export const CONTEXT_BETA = 'context-management-2025-06-27';
export const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
// Reports about how much the model has reasoned so far, while it does. The newest models send nothing else until they are done.
export const THINKING_COUNT_BETA = 'thinking-token-count-2026-05-13';
export function betasFor({ context_management, thinking, stream }: Partial<MessageBody>): string[] {
  return [
    ...(context_management ? [CONTEXT_BETA] : []),
    ...(thinking?.block_binding ? [BINDING_BETA] : []),
    ...(stream && thinking?.type === 'adaptive' ? [THINKING_COUNT_BETA] : [])
  ];
}

// web_fetch opens a page in full, but only at an address that is already in the conversation, so it works together with web_search.
// It has no fee of its own: the page counts as input tokens.
// These are the versions whose results go straight to the model. The newer ones filter them first with code that runs in a container
// at Anthropic. That container would have to be carried from request to request, and it can expire while the user decides about a tool call.
const webTools = ({ searches, pages, pageTokens }: WebLimits): WebTool[] => [
  { type: 'web_search_20250305', name: 'web_search', max_uses: searches },
  { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: pages, max_content_tokens: pageTokens }
];

const budgetShare: Partial<Record<Effort, number>> = { low: 0.25, medium: 0.5, high: 0.75 };
function thinkingFields({
  model,
  thinking: level = 'auto',
  maxTokens,
  dropStaleReasoning
}: ModelRequest): Pick<MessageBody, 'thinking' | 'output_config'> {
  if (level === 'off') return { thinking: { type: 'disabled' } };
  // Takes no other field.
  if (level === 'between_tools') return { thinking: { type: 'between_tools' } };
  // Without `display`, most models send their reasoning with an empty text. Asking for the summary costs nothing extra.
  const shown: Partial<ThinkingConfig> = {
    display: 'summarized',
    ...(dropStaleReasoning ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {})
  };
  // Naming the mode a model uses anyway changes nothing, but it is the only place where the options can be given.
  // No Claude model has a level called minimal.
  if (level === 'auto' || level === 'minimal') return thinksUnasked(model) ? { thinking: { type: 'adaptive', ...shown } } : {};
  if (!needsBudget(model)) return { thinking: { type: 'adaptive', ...shown }, output_config: { effort: level } };
  const budget = Math.min(maxTokens - 1, Math.max(1024, Math.floor(maxTokens * (budgetShare[level] ?? 0.75))));
  // Opus 4.5 is the one older model that takes an effort level as well.
  return {
    thinking: { type: 'enabled', budget_tokens: budget, ...shown },
    ...(model.startsWith('claude-opus-4-5') ? { output_config: { effort: level } } : {})
  };
}

// The oldest tool results give way to a short placeholder; the newest four stay. Each time costs one new cache write, so it only
// happens when it clears at least a quarter of the threshold.
const trimming = ({ from, keep }: NonNullable<ModelRequest['trimToolResults']>) => ({
  edits: [
    {
      type: 'clear_tool_uses_20250919',
      trigger: { type: 'input_tokens', value: from },
      keep: { type: 'tool_uses', value: 4 },
      clear_at_least: { type: 'input_tokens', value: Math.max(5000, Math.round(from / 4)) },
      exclude_tools: keep
    }
  ]
});

// The API puts tools, system, and messages one after another and can reuse any beginning that ended at a marked block before.
// Three markers of the four allowed:
//  1. the system text, which also covers the tools in front of it;
//  2. the last block of the last message: what the next request will start with;
//  3. the last block three messages earlier. Every step adds two messages, so this is where the previous request ended.
// Reasoning cannot carry a marker, and the API refuses one on an empty text.
const markable = (block: ContentBlock) =>
  ['image', 'document', 'tool_use', 'tool_result'].includes(block.type) || (block.type === 'text' && block.text.trim() !== '');
function markForCache(body: MessageBody, mode: CacheMode = 'off'): MessageBody {
  if (mode === 'off') return body;
  const cache_control: CacheControl = mode === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
  // Works on copies: the conversation itself never carries a marker.
  const messages = [...body.messages];
  for (const index of new Set([messages.length - 1, messages.length - 3])) {
    const message = messages[index];
    const at = message?.content.findLastIndex(markable) ?? -1;
    if (at >= 0) {
      messages[index] = {
        ...message,
        content: message.content.with(at, { ...message.content[at], cache_control } as unknown as ContentBlock)
      };
    }
  }
  return {
    ...body,
    messages,
    ...(typeof body.system === 'string' && body.system.trim()
      ? { system: [{ type: 'text' as const, text: body.system, cache_control }] }
      : {})
  };
}

// A conversation can hold blocks that this API refuses:
// - reasoning without a signature, which older versions of this app saved;
// - a web search without a result, because the turn was stopped while it ran. Only in the last message it is what the API asked for: a
//   search it paused and goes on with;
// - web results without the API's own mark, which come from another provider.
// Leaving them out depends on nothing but the block and its place, so a later request begins with the same text as an earlier one.
function acceptable(messages: ApiMessage[]): ApiMessage[] {
  const blocks = messages.flatMap(message => message.content);
  const unmarked = new Set(
    blocks.flatMap(block =>
      block.type === 'web_search_tool_result' && Array.isArray(block.content) && block.content.some(item => !item.encrypted_content)
        ? [block.tool_use_id]
        : []
    )
  );
  const answered = new Set(
    blocks.flatMap(block =>
      (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') && !unmarked.has(block.tool_use_id)
        ? [block.tool_use_id]
        : []
    )
  );
  const accepts = (block: ContentBlock, last: boolean) => {
    if (block.type === 'thinking') return !!block.signature;
    if (block.type === 'server_tool_use') return answered.has(block.id) || (last && !unmarked.has(block.id));
    return block.type !== 'web_search_tool_result' || !unmarked.has(block.tool_use_id);
  };
  return messages.flatMap((message, index) => {
    const content = message.content.filter(block => accepts(block, index === messages.length - 1));
    return content.length ? [{ ...message, content }] : [];
  });
}

export function messageBody(request: ModelRequest): MessageBody {
  const { model, maxTokens, system, messages, web, trimToolResults, cache } = request;
  const tools = [...(request.tools ?? []), ...(web ? webTools(web) : [])];
  return markForCache(
    {
      model,
      max_tokens: maxTokens,
      ...(system ? { system } : {}),
      ...(tools.length ? { tools } : {}),
      ...thinkingFields(request),
      ...(trimToolResults ? { context_management: trimming(trimToolResults) } : {}),
      messages: acceptable(messages)
    },
    cache
  );
}
// Counting takes the same request without the output limit and without web tools: what the web adds is covered by its own allowance.
export function countBody(request: ModelRequest): Omit<MessageBody, 'max_tokens'> {
  const { max_tokens, ...body } = messageBody({ ...request, web: undefined, cache: 'off' });
  return body;
}
