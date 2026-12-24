// Web access of one turn: which web tools a request offers, what they may cost, and the question to the user when it is not allowed yet.
import { dropAllThinking } from '../conversation/thinking.ts';
import type { WebLimits } from '../providers/contract.ts';
import type { ContentBlock, Price, ToolInput } from '../types.ts';
import { isText } from '../values.ts';
import { webGranted } from './tools.ts';
import type { TurnContext } from './turn-context.ts';

// How many pages one request may read in full, and how long each may be. What a search returns cannot be limited, only expected.
const pages = 5;
const pageTokens = 40000;
const tokensPerSearch = 15000;

export class Web {
  private readonly context: TurnContext;
  private granted: boolean;
  constructor(context: TurnContext) {
    this.context = context;
    this.granted = this.mode === 'on';
  }
  get mode() {
    const { settings, provider } = this.context;
    return provider.noWebSearch ? 'off' : settings.webAccess || 'off';
  }
  // Whether the model has to ask before it can use the web.
  get mustAsk() {
    return this.mode === 'ask' && !this.granted;
  }
  // What the next request may read from the web, if anything.
  get limits(): WebLimits | undefined {
    return this.granted ? { searches: this.context.settings.webMaxUses || 5, pages, pageTokens } : undefined;
  }

  // The most that searching and reading pages may add to the request. Token counting cannot see any of it.
  allowance(price: Price, inputTokens: number): number {
    const { limits } = this;
    if (!limits) return 0;
    const { input, cacheRead = input } = price.high || price;
    // A search that opens pages itself can use its steps for more searches instead.
    const searches = limits.searches + (this.context.provider.searchOpensPages ? limits.pages : 0);
    // After every step the model reads the request again, from the cache when there is one.
    const tokens = limits.searches * tokensPerSearch + limits.pages * limits.pageTokens;
    const reread = (limits.searches + limits.pages) * inputTokens;
    return (
      searches * (price.webSearch ?? 0) + (tokens * input + reread * (this.context.settings.cacheMode === 'off' ? input : cacheRead)) / 1e6
    );
  }
  // The provider fetches the pages, so they cannot be checked here: any result counts as untrusted.
  screen(content: ContentBlock[]) {
    const level = this.context.settings.webCareful || 'commands';
    if (level === 'off' || !content.some(block => block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result')) {
      return;
    }
    this.context.careful.start('web pages and search results', level);
  }
  // The provider runs these tools itself, and only while access is granted. The model may remember one from an earlier turn and call it
  // like any other tool.
  explainUnavailable(name: string): string {
    return this.mode === 'off'
      ? 'Web access is turned off in this app.'
      : `The ${name} tool is not available in this request: web access lasts for one turn only. Call request_web_access to ask for it again.`;
  }
  async request(input: ToolInput): Promise<string> {
    const { actions, history, provider } = this.context;
    if (this.mode === 'off') throw new Error('Web access is turned off in this app.');
    if (this.granted) return 'Web access is already available for this turn.';
    const action = actions.create('web', { reason: isText(input.reason) ? input.reason.slice(0, 1000) : '' });
    if (!(await actions.decide(action))) throw new Error('The user denied web access. Continue without searching the web.');
    const result = 'Web access granted for this turn.';
    actions.update(action, 'completed', result);
    this.granted = true;
    // The tool list just changed (request_web_access gave way to web_search). Where reasoning is signed together with that list, none of it
    // would be accepted any more, including this turn's. Leave it out instead of failing the request.
    if (provider.reasoningScope === 'conversation') dropAllThinking(history);
    return `${result} ${webGranted(provider)}`;
  }
}
