// One turn: from the user's message to the end of the model's answer. Every round is one paid request. When the answer calls
// tools, they run and their results go into the next round.
import { readBatchReport } from '../conversation/batch-report.ts';
import { compactSession, summarizeAt } from '../conversation/compact.ts';
import { checkAttachmentLimits, expandBlock } from '../conversation/context.ts';
import { fitResult, makeRoom } from '../conversation/old-results.ts';
import { readOutcome, type Outcome } from '../conversation/outcome.ts';
import { startingHistory } from '../conversation/replay.ts';
import {
  checkThinking,
  declinedContext,
  dropAllThinking,
  dropMismatchedThinking,
  reasoningContext,
  sessionSettings
} from '../conversation/thinking.ts';
import { PaidRequests } from '../costs/paid-request.ts';
import { getPrice, outputLimit, reserveFor } from '../costs/pricing.ts';
import { waysOut } from '../costs/ways-out.ts';
import { Outputs } from '../project/checks.ts';
import { FolderSet } from '../project/folders.ts';
import { gitReview } from '../project/git.ts';
import { verifyRoot } from '../project/paths.ts';
import type { Processes } from '../project/processes.ts';
import type { ModelAccess, ModelRequest, TokenCount } from '../providers/contract.ts';
import { providerOf } from '../providers/registry.ts';
import { withSafety } from '../safety.ts';
import type { Store } from '../data/store.ts';
import type {
  ClientTool,
  ContentBlock,
  Emit,
  MessageResult,
  Price,
  Rate,
  RequestContext,
  Session,
  Settings,
  ToolInput,
  ToolResultBlock,
  ToolUseBlock,
  Usage
} from '../types.ts';
import { errorCode, errorMessage, isObject, isText } from '../values.ts';
import type { McpServers } from '../mcp/servers.ts';
import { Actions } from './actions.ts';
import { CarefulMode } from './careful.ts';
import { Changes } from './changes.ts';
import { explore } from './explore.ts';
import { FileReader } from './file-tools.ts';
import { conversationContext } from './instructions.ts';
import { interactionHandlers } from './interaction.ts';
import { mediaViewer, screenshotFile } from './media.ts';
import { RequestProgress } from './progress.ts';
import { Recovery } from './recovery.ts';
import { isServerTool, ServerTools } from './server-tools.ts';
import { accessTool, permissionGuidance, webGuidance } from './tools.ts';
import type { Approve, CodeContext, TakeScreenshot, ToolHandlers, ToolOutcome, TurnContext } from './turn-context.ts';
import { Web } from './web.ts';

interface AgentInput {
  store: Store;
  session: Session;
  models: ModelAccess;
  emit: Emit;
  signal: AbortSignal;
  approve: Approve;
  screenshot?: TakeScreenshot | null;
  processes?: Processes | null;
  servers?: McpServers | null;
  outputs?: Outputs;
  // A shorter answer than the one in the settings, for this turn only.
  maxTokens?: number;
}
// The full output of long commands, for read_command_output.
const sharedOutputs = new Outputs();

// Replaces older messages with a summary when the last request showed that the context has become large. Returns what it cost.
async function summarizeWhenLarge({ store, session, models, signal, emit }: AgentInput, settings: Settings): Promise<number> {
  const limit = summarizeAt(settings, models.describe(settings.model));
  const lastInput = limit > 0 ? store.spending.lastInputTokens(session.id, store.messages.compaction(session.id)?.created || '') : null;
  if (!lastInput || lastInput <= limit) return 0;
  try {
    const summary = await compactSession({ store, session, models, signal, emit, settings });
    emit('notice', { text: `Summarized ${summary.summarized} earlier messages to save tokens. The full conversation stays visible here.` });
    return summary.cost;
  } catch (error) {
    if (signal.aborted) throw error;
    if (errorCode(error) !== 'NOTHING') {
      emit('notice', { text: `Summarizing failed, so the full conversation is sent as it is: ${errorMessage(error)}` });
    }
    return 0;
  }
}

function batchReport({ store, session }: CodeContext, input: ToolInput): string {
  const finished = store.batches.list(session.id).filter(batch => batch.status === 'ended' && batch.has_report);
  const batch = input.batch_id ? finished.find(item => item.id === input.batch_id) : finished[0];
  const entries = batch ? store.batches.report(batch.id, session.id) : null;
  if (!entries) {
    throw new Error(
      finished.length
        ? 'That batch has no saved report. Finished batches of this conversation: ' +
            finished.map(item => `${item.id} (${item.files.length} files)`).join(', ')
        : 'This conversation has no finished batch review with a saved report.'
    );
  }
  return readBatchReport(entries, { path: input.path, severity: input.severity, offset: input.offset });
}

function codeHandlers(context: CodeContext, changes: Changes): ToolHandlers {
  const { workspace, session } = context;
  const show = mediaViewer(context);
  return {
    ...new FileReader(context.folders, show).handlers(),
    ...changes.handlers(),
    ...interactionHandlers(context),
    explore: input => explore(context, input),
    screenshot: input => screenshotFile(context, show, input),
    git_diff: input => gitReview(session.repo, { ...input, path: workspace.relativize(input.path) }),
    read_batch_report: input => batchReport(context, input)
  };
}

// The assistant message names the tool calls that were left out, in front of the calls that did run, so the model and the person
// reading the conversation both see that nothing was done for them.
function noteDropped(content: ContentBlock[], dropped: string[], assistant: string): ContentBlock[] {
  if (!dropped.length) return content;
  const note: ContentBlock = {
    type: 'text',
    text: `[${assistant}'s answer ended too early, so ${dropped.map(name => `the ${name} call`).join(' and ')} ${dropped.length === 1 ? 'was' : 'were'} discarded and nothing was run.]`
  };
  const first = content.findIndex(block => block.type === 'tool_use');
  return first < 0 ? [...content, note] : [...content.slice(0, first), note, ...content.slice(first)];
}

class Turn {
  private readonly context: TurnContext;
  private readonly request: RequestContext;
  private readonly maxTokens: number;
  private readonly recovery: Recovery;
  private readonly web: Web;
  private readonly changes: Changes | null;
  private readonly handlers: ToolHandlers;
  private readonly servers: ServerTools | null;
  constructor(context: TurnContext, code: CodeContext | null, request: RequestContext, servers: McpServers | null) {
    this.context = context;
    this.request = request;
    const { settings, model, provider, store, history, emit } = context;
    checkThinking(settings, model);
    this.maxTokens = outputLimit(settings, model);
    this.recovery = new Recovery(
      { store, history, emit, thinking: settings.thinkingLevel, provider },
      code ? Number(settings.trimTurnAt) : 0
    );
    this.web = new Web(context);
    this.changes = code ? new Changes(code) : null;
    this.handlers = code && this.changes ? codeHandlers(code, this.changes) : {};
    this.servers = servers && new ServerTools(context, servers, request.tools ?? []);
  }

  async run() {
    const { settings, signal, emit } = this.context;
    for (let round = 1; round <= settings.maxRounds; round++) {
      signal.throwIfAborted();
      if (!(await this.round(round))) return;
      signal.throwIfAborted();
    }
    emit('notice', { text: `Stopped after ${settings.maxRounds} model requests to control costs. Send another message to continue.` });
  }

  private tools(): ClientTool[] {
    if (this.context.model.tools === false) return [];
    const ask = accessTool(this.context.provider);
    const tools = [...(this.request.tools || []), ...(this.web.mustAsk ? [ask] : [])];
    if (this.web.limits) return tools;
    // The API requires tool definitions whenever history contains tool blocks, even if web access was later turned off.
    const needed = this.context.history.some(message =>
      message.content.some(block => block.type === 'tool_use' || block.type === 'tool_result')
    );
    return tools.length || !needed ? tools : [ask];
  }
  // One request and what follows from it. Returns whether the turn goes on.
  private async round(round: number): Promise<boolean> {
    const { result, writtenFor } = await this.ask(round);
    const {
      store,
      session,
      history,
      emit,
      provider: { assistant }
    } = this.context;
    const outcome = readOutcome(result, assistant);
    const { calls, dropped, problem, advice } = outcome;
    // What was already on the screen gives way to a message that says what happened. A notice would be gone after a reload.
    if (outcome.state === 'discarded') {
      emit(
        'message',
        store.messages.add(
          session.id,
          'assistant',
          [{ type: 'text', text: `[${problem} ${advice}${result.cost === 0 ? ' This request was not charged.' : ''}]` }],
          undefined,
          declinedContext(writtenFor, !outcome.switchHelps)
        )
      );
      return false;
    }
    // An answer without a word would leave the reader with nothing, so the reason takes its place and stays in the conversation.
    const wordless = !!problem && !outcome.text && !calls.length && !dropped.length;
    const reason: ContentBlock[] = wordless ? [{ type: 'text', text: `[${problem} ${advice}]` }] : [];
    const content = [...noteDropped(outcome.content, dropped, assistant), ...reason];
    const message = store.messages.add(session.id, 'assistant', content, undefined, writtenFor);
    history.push({ role: 'assistant', content, id: message.id, ctx: writtenFor });
    emit('message', message);
    this.web.screen(content);
    // An answer that was cut off after complete calls goes on with their results, so there is nothing to tell.
    if (problem && !wordless && (dropped.length || !calls.length)) emit('notice', { text: `${problem} ${advice}`.trim() });
    if (!calls.length) return this.finish(result, outcome);
    await this.runTools(calls);
    return true;
  }

  // Sends the conversation and returns the answer. A request that the API refuses for a reason that can be repaired is changed and sent again.
  private async ask(round: number): Promise<{ result: MessageResult; writtenFor: string }> {
    const { settings, provider, models, signal, history, requests, emit } = this.context;
    const { assistant } = provider;
    for (;;) {
      const tools = this.tools();
      // Reasoning written for another model or tool list (for instance in Ask-first web mode, after access was granted) cannot be reused.
      // It is left out here, quietly, instead of waiting for the API to refuse the request.
      const writtenFor = reasoningContext(settings.model, tools, !!this.web.limits);
      dropMismatchedThinking(history, writtenFor, provider.reasoningScope);
      const request = this.modelRequest(tools);
      emit('status', { text: round > 1 ? 'Continuing with tool results…' : 'Counting tokens…' });
      const counted = await models.count(request, signal).catch((error: unknown) => {
        if (this.recovery.recover(error)) return null;
        throw error;
      });
      if (!counted || this.makeRoom(counted)) continue;
      signal.throwIfAborted();
      const inputTokens = counted.tokens;
      const { price, reserve } = this.checkBudget(request, counted);
      emit('estimate', { inputTokens, reserve, round, ...(counted.estimated ? { approximate: true } : {}) });
      emit('status', { text: `Request sent. Waiting for ${assistant} to start…` });
      const progress = new RequestProgress(emit, { round, inputTokens, price, assistant });
      const sent = await requests
        .send(
          { request, price, inputTokens, reserve, interruptedNote: 'Interrupted · estimated from the tokens received' },
          progress.handlers()
        )
        .finally(() => progress.stop());
      if (sent.ok) {
        this.recovery.accepted();
        return { result: sent.result, writtenFor };
      }
      if (sent.rejected && !progress.text && this.recovery.recover(sent.error)) continue;
      this.keepWhatCame(sent, progress.text, writtenFor);
      throw sent.error;
    }
  }
  // Whether the request had filled the model's window and got smaller, so it has to be counted again.
  private makeRoom({ tokens }: TokenCount): boolean {
    const { history, model, provider, emit } = this.context;
    const count = makeRoom(history, tokens, model);
    if (!count) return false;
    if (provider.reasoningScope === 'conversation') dropAllThinking(history);
    const what = count === 1 ? 'one older result of its tools was' : `${count} older results of its tools were`;
    emit('notice', {
      text: `This turn has almost filled what ${model.name} can read at once, so ${what} left out of the next request. It can read the files again.`
    });
    return true;
  }
  private keepWhatCame(sent: { rejected: boolean; usage: Usage; cost: number }, text: string, writtenFor: string) {
    if (!sent.rejected) this.reportInterrupted(sent.usage, sent.cost);
    if (text) this.keepPartial(text, writtenFor);
  }
  // The most this request can cost, or an error when the budget has no room for it.
  private checkBudget(request: ModelRequest, counted: TokenCount) {
    const { settings, models, requests } = this.context;
    // Read for every request: some prices depend on the hour, and a turn can take long.
    const price = priceOf(settings);
    const allowance = (rate: Rate, tokens: number) => this.web.allowance(rate, tokens);
    const reserve = reserveFor(request, counted, price, allowance(price, counted.tokens));
    requests.guard(reserve, room => waysOut({ request, counted, settings, models, allowance }, room));
    return { price, reserve };
  }
  private modelRequest(tools: ClientTool[]): ModelRequest {
    const { session, settings, provider, history } = this.context;
    const web = this.web.limits;
    return {
      // The safety rules are not saved with the conversation, so they are always the current ones and come before everything else.
      model: settings.model,
      maxTokens: this.maxTokens,
      system: `${withSafety(this.request.system)}${permissionGuidance(tools)}${webGuidance(this.web.mode, provider)}`,
      ...(tools.length ? { tools } : {}),
      ...(web ? { web } : {}),
      thinking: settings.thinkingLevel,
      cache: settings.cacheMode,
      conversation: session.id,
      ...this.recovery.parameters(),
      messages: history.map(({ role, content }) => ({ role, content }))
    };
  }
  private keepPartial(text: string, writtenFor: string) {
    const { store, session, emit } = this.context;
    emit(
      'message',
      store.messages.add(
        session.id,
        'assistant',
        [{ type: 'text', text: text + '\n\n[Response interrupted before completion.]' }],
        undefined,
        writtenFor
      )
    );
  }
  private reportInterrupted(usage: Usage, cost: number) {
    const { provider, emit } = this.context;
    if (provider.local) return emit('notice', { text: 'The request was interrupted. A model on this computer costs nothing.' });
    const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
    emit('notice', {
      text: `The request was interrupted. Recorded ≈ $${cost.toFixed(4)} (${input.toLocaleString('en-US')} tokens in, ≈ ${(usage.output_tokens || 0).toLocaleString('en-US')} out received). Reasoning that was not streamed to the app cannot be counted, so ${provider.company} may have billed more. Enter the exact figure under Settings → View usage ledger → Reconcile.`
    });
  }

  // An answer without tool calls. Returns whether the turn goes on all the same.
  private async finish({ stop_reason }: MessageResult, { dropped }: Outcome): Promise<boolean> {
    const { store, session, history, emit } = this.context;
    // A long web search can pause the turn. Sending the assistant message back resumes it.
    if (stop_reason === 'pause_turn') {
      emit('status', { text: 'Continuing the web search…' });
      return true;
    }
    const failure = stop_reason === 'end_turn' && !dropped.length ? await this.changes?.projectCheck() : null;
    if (failure) {
      const note = store.messages.add(session.id, 'user', [{ type: 'text', text: failure }]);
      history.push({ role: 'user', content: note.content, id: note.id });
      emit('message', note);
      return true;
    }
    return false;
  }

  private async callTool(call: ToolUseBlock) {
    this.context.signal.throwIfAborted();
    // A full path inside the project works like the relative one, and @name/path reaches an added folder. The stored call is left as the
    // model wrote it.
    const input = isObject(call.input) ? call.input : {};
    if (call.name === 'web_search' || call.name === 'web_fetch') throw new Error(this.web.explainUnavailable(call.name));
    const fromServer = isServerTool(call.name);
    if (call.name !== 'request_web_access' && !fromServer && !this.changes) throw new Error('Tools are unavailable in Chat mode.');
    this.context.emit('tool', { name: call.name, input: call.input });
    if (fromServer && this.servers) return this.servers.call(call, input);
    if (call.name === 'request_web_access') return this.web.request(input);
    if (!Object.hasOwn(this.handlers, call.name)) throw new Error(`Unknown tool: ${call.name}`);
    return this.handlers[call.name](input, call);
  }
  private async outcomeOf(call: ToolUseBlock): Promise<ToolOutcome> {
    try {
      const outcome = await this.callTool(call);
      return isText(outcome) || Array.isArray(outcome) ? { content: outcome } : outcome;
    } catch (error) {
      return { content: errorMessage(error) || 'The action was cancelled.', failed: true };
    }
  }
  // Runs the calls one after another and saves one result for every call, including cancelled or rejected ones.
  private async runTools(calls: ToolUseBlock[]) {
    const { store, session, history, careful, model } = this.context;
    const results: ToolResultBlock[] = [];
    let lastOutside: { block: ToolResultBlock; text: string } | null = null;
    for (const call of calls) {
      const { content, failed } = await this.outcomeOf(call);
      const block: ToolResultBlock = { type: 'tool_result', tool_use_id: call.id, content, ...(failed ? { is_error: true } : {}) };
      if (!Array.isArray(content)) {
        const finished = careful.finishResult(fitResult(content, model, 256000), call);
        block.content = finished.text;
        if (finished.wrapped) lastOutside = { block, text: finished.text };
      }
      results.push(block);
    }
    // One reminder of the user's request after the last outside result of the step, instead of one after every result.
    if (lastOutside) lastOutside.block.content = `${lastOutside.text}\n${careful.reminder()}`;
    store.messages.add(session.id, 'user', results);
    history.push({ role: 'user', content: results.map(block => expandBlock(store, block)) });
  }
}

function priceOf({ model, priceOverrides }: Settings): Price {
  const price = getPrice(model, priceOverrides);
  if (!price) throw new Error('Set token prices for this model in Settings before sending a message.');
  return price;
}

export async function runAgent(input: AgentInput): Promise<void> {
  const {
    store,
    session,
    models,
    emit,
    signal,
    approve,
    screenshot = null,
    processes = null,
    servers = null,
    outputs = sharedOutputs
  } = input;
  const chosen = sessionSettings(store, session, models);
  const settings = { ...chosen, maxTokens: Math.min(chosen.maxTokens, input.maxTokens ?? Infinity) };
  const model = models.describe(settings.model);
  const { provider } = providerOf(settings.model);
  priceOf(settings);
  // The project, plus the other folders the user added to this conversation.
  const folders = session.mode === 'code' ? new FolderSet(session.repo, session.folders || []) : null;
  if (folders) await verifyRoot(folders.main.root);
  const summaryCost = await summarizeWhenLarge(input, settings);
  const { history, leftOut } = startingHistory(store, session.id, { provider, model, shorten: settings.pruneResults !== false });
  if (leftOut) {
    const what = leftOut === 1 ? 'an image or PDF' : `${leftOut} images or PDFs`;
    const were = leftOut === 1 ? 'it was' : 'they were';
    emit('notice', {
      text: `${model.name} cannot read ${what} of this conversation, so ${were} left out. Choose another model if they matter for the answer.`
    });
  }
  checkAttachmentLimits(history);
  const request = await conversationContext(store, { session, settings, model, folders, serverTools: servers?.offered() ?? [], emit });
  const context: TurnContext = {
    store,
    session,
    settings,
    signal,
    emit,
    approve,
    history,
    models,
    model,
    provider,
    careful: new CarefulMode(history, !!request.tools?.length, emit),
    actions: new Actions({ store, session, emit, signal, approve }),
    requests: new PaidRequests({ store, session, settings, models, signal, emit }, summaryCost)
  };
  const code: CodeContext | null = folders ? { ...context, folders, workspace: folders.main, outputs, processes, screenshot } : null;
  await new Turn(context, code, request, servers).run();
}
