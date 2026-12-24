// "What will the next message cost?" before it is sent. It counts the tokens of the request the agent would build
// (token counting is free) and prices them. Nothing is recorded, reserved, or sent to the model. The conversation may not exist yet:
// then its first request is built the way the agent would build it.
import { calculateCost, getPrice, outputLimit } from '../costs/pricing.ts';
import { checkThinking, dropAllThinking, sessionSettings } from '../conversation/thinking.ts';
import { startingHistory } from '../conversation/replay.ts';
import { startingContext } from './instructions.ts';
import { permissionGuidance } from './tools.ts';
import type { ModelAccess, ModelRequest } from '../providers/contract.ts';
import { errorKind } from '../providers/errors.ts';
import { providerOf } from '../providers/registry.ts';
import { FolderSet } from '../project/folders.ts';
import { withSafety } from '../safety.ts';
import type { TurnEstimate } from '../page-data.ts';
import type { CacheMode, ClientTool, ContentBlock, Price, Session, Usage } from '../types.ts';
import type { Store } from '../data/store.ts';

type Planned = Pick<Session, 'id' | 'model' | 'mode' | 'repo' | 'instructions' | 'folders'>;
interface EstimateInput {
  store: Store;
  session: Planned;
  models: Pick<ModelAccess, 'count' | 'describe'>;
  content: ContentBlock[];
  serverTools: ClientTool[];
  signal?: AbortSignal;
}
// What the input costs when the cache has forgotten the conversation, and when it still holds `cached` tokens of it.
function inputCosts(tokens: number, cached: number, cacheMode: CacheMode, price: Price) {
  if (cacheMode === 'off') {
    const cost = calculateCost({ input_tokens: tokens }, price);
    return { costCold: cost, costWarm: cost };
  }
  const written = (count: number): Usage => ({
    cache_creation_input_tokens: count,
    ...(cacheMode === '1h' ? { cache_creation: { ephemeral_1h_input_tokens: count } } : {})
  });
  return {
    costCold: calculateCost(written(tokens), price),
    costWarm: calculateCost({ cache_read_input_tokens: cached, ...written(tokens - cached) }, price)
  };
}

export async function estimateTurn({ store, session, models, content, serverTools, signal }: EstimateInput): Promise<TurnEstimate> {
  const settings = sessionSettings(store, session, models);
  const model = models.describe(settings.model);
  const price = getPrice(settings.model, settings.priceOverrides);
  if (!price) throw new Error('Set token prices for this model in Settings first.');
  const { history } = startingHistory(
    store,
    session.id,
    { provider: providerOf(settings.model).provider, model, shorten: settings.pruneResults !== false },
    content
  );
  const context =
    store.conversations.context(session.id) ??
    (await startingContext({
      session,
      settings,
      model,
      folders: session.mode === 'code' ? new FolderSet(session.repo, session.folders) : null,
      serverTools,
      emit: () => {}
    }));
  checkThinking(settings, model);
  const request = (): ModelRequest => ({
    model: settings.model,
    ...context,
    system: `${withSafety(context.system)}${permissionGuidance(context.tools ?? [])}`,
    thinking: settings.thinkingLevel,
    maxTokens: outputLimit(settings, model),
    messages: history.map(({ role, content }) => ({ role, content }))
  });
  let counted;
  try {
    counted = await models.count(request(), signal);
  } catch (error) {
    // Reasoning that can no longer be reused is left out of a real request as well.
    if (errorKind(error) !== 'reasoning' || !dropAllThinking(history)) throw error;
    counted = await models.count(request(), signal);
  }
  const inputTokens = counted.tokens;
  const cacheMode = settings.cacheMode || 'off';
  // The size of the last request tells how much of the prompt the cache can still hold. It lasts five minutes (or an hour) after its last use.
  const lastInput = store.spending.lastInputTokens(session.id, store.messages.compaction(session.id)?.created || '') || 0;
  return {
    model: settings.model,
    inputTokens,
    approximate: counted.estimated === true,
    newTokens: lastInput ? Math.max(0, inputTokens - lastInput) : inputTokens,
    contextLimit: model.maxInput || null,
    cacheMode,
    ...inputCosts(inputTokens, Math.min(lastInput, inputTokens), cacheMode, price),
    outputPer1k: (price.high || price).output / 1000,
    sessionSpent: store.spending.by(session.id),
    sessionLimit: settings.sessionLimit || 0
  };
}
