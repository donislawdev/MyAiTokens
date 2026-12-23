// What to do when the API refuses a request before generating anything: change the request so that it fits, and try again.
import { dropAllThinking, dropEarlierThinking, isThinkingBlock } from '../conversation/thinking.ts';
import type { ModelRequest, ProviderDefinition, RequestOption } from '../providers/contract.ts';
import { ProviderError } from '../providers/errors.ts';
import type { Store } from '../data/store.ts';
import type { Emit, HistoryMessage, ThinkingLevel } from '../types.ts';

// In a long turn, the API may leave out the oldest tool results: the model can read a file again when it needs it. What the user
// decided and what the model planned cannot be read again, so those results stay.
const keptResults = ['update_plan', 'ask_user', 'remember', 'request_folder_access', 'request_web_access'];

export class Recovery {
  private readonly context: {
    store: Store;
    history: HistoryMessage[];
    emit: Emit;
    thinking: ThinkingLevel;
    provider: Pick<ProviderDefinition, 'company' | 'options'>;
  };
  // The input size from which old tool results are left out. 0 turns it off.
  private trimAt: number;
  private stage = 0;
  private dropStale = false;
  private canDropStale: boolean;
  private showReasoning: boolean;
  constructor(context: Recovery['context'], trimAt: number) {
    const {
      provider: { options },
      thinking
    } = context;
    this.context = context;
    this.trimAt = options.includes('trimToolResults') ? trimAt : 0;
    this.canDropStale = options.includes('dropStaleReasoning') && thinking !== 'off';
    this.showReasoning = options.includes('showReasoning') && thinking !== 'off';
  }

  // The parts of a request that may change after a refusal.
  parameters(): Pick<ModelRequest, RequestOption> {
    return {
      ...(this.trimAt > 0 ? { trimToolResults: { from: this.trimAt, keep: keptResults } } : {}),
      ...(this.dropStale ? { dropStaleReasoning: true } : {}),
      ...(this.showReasoning ? { showReasoning: true } : {})
    };
  }
  // A request went through, so the next one may recover from refused reasoning again.
  accepted() {
    this.stage = 0;
  }
  // Whether the request was changed and is worth another try.
  recover(error: unknown): boolean {
    if (!(error instanceof ProviderError)) return false;
    if (error.kind === 'option') return this.giveUpOption(error);
    return error.kind === 'reasoning' && this.repairReasoning();
  }

  // The messages that still carry reasoning, so the ones the API refuses can be remembered and left out from then on.
  private reasoningIds(): string[] {
    return this.context.history.flatMap(message =>
      message.id && message.role === 'assistant' && message.content.some(isThinkingBlock) ? [message.id] : []
    );
  }
  // Signed reasoning can stop being valid (after a summary, a removed attachment, a model change, or a change of the tool list).
  // The API then rejects the request before generating anything, so it is safe to change the request and try again. In order:
  // 1. leave out the reasoning of finished turns, which is never required,
  // 2. let the API drop only the blocks that no longer fit, which keeps the rest of the reasoning,
  // 3. leave out all reasoning, including the turn in progress.
  // The steps are counted per request, not per turn: a later step of the same turn can run into this again (new reasoning is
  // written all the time), and must be able to recover as well. At most three retries per request, so it can never loop.
  private repairReasoning(): boolean {
    if (this.stage >= 3) return false;
    const { store, history, emit } = this.context;
    const before = this.reasoningIds();
    if (this.stage === 0) {
      this.stage = 1;
      if (dropEarlierThinking(history)) {
        const kept = new Set(this.reasoningIds());
        store.messages.markReasoningStale(before.filter(id => !kept.has(id)));
        emit('notice', {
          text: 'Earlier reasoning could not be reused (it was created before a summary, a removed attachment, or with another model or tool list), so it was left out of this request. Your messages are unchanged.'
        });
        return true;
      }
    }
    if (this.stage === 1) {
      this.stage = 2;
      if (this.canDropStale && !this.dropStale) {
        this.dropStale = true;
        return true;
      }
    }
    this.stage = 3;
    if (!dropAllThinking(history)) return false;
    store.messages.markReasoningStale(before);
    emit('notice', {
      text: 'The reasoning of this step could not be reused either (the tool list changed since it was written), so it was left out too. Your messages are unchanged.'
    });
    return true;
  }
  // The API did not accept an optional part of the request: go on without it.
  private giveUpOption({ option }: ProviderError): boolean {
    const { emit, provider } = this.context;
    if (option === 'dropStaleReasoning' && this.dropStale) {
      this.dropStale = this.canDropStale = false;
      return true;
    }
    if (option === 'showReasoning' && this.showReasoning) {
      this.showReasoning = false;
      emit('notice', {
        text: `${provider.company} does not show this account the model's reasoning, so you only see the answer. The model reasons all the same. ${provider.company} may ask you to verify your organization first: see your account there.`
      });
      return true;
    }
    if (option !== 'trimToolResults' || !this.trimAt) return false;
    this.trimAt = 0;
    emit('notice', {
      text: `${provider.company} did not accept trimming old tool results for this model, so the full turn is sent instead. You can turn it off under Settings → Model.`
    });
    return true;
  }
}
