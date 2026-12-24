// Every request that costs money goes through here: the spending guard, a reservation that survives a crash, and the
// settlement with the real cost. A conversation turn, the explorer, and a summary differ only in what they ask.
import type { ModelAccess, ModelRequest, StreamHandlers } from '../providers/contract.ts';
import type { Store } from '../data/store.ts';
import type { Emit, MessageResult, Price, Session, Settings, Usage, WayOut } from '../types.ts';
import { errorStatus } from '../values.ts';
import { guardMessage, LimitError, roomForTurn } from './budget.ts';
import { OutputMeter } from './output-meter.ts';
import { calculateCost, interruptedCost, interruptedUsage, isFree } from './pricing.ts';

interface PaidRequest {
  request: ModelRequest;
  price: Price;
  inputTokens: number;
  reserve: number;
  // What the usage ledger says about this request, and about one that was cut off.
  note?: string;
  interruptedNote: string;
}
type PaidResult =
  | { ok: true; result: MessageResult; cost: number }
  // `rejected`: the API answered with an error before generating anything, so nothing was billed.
  | { ok: false; error: unknown; rejected: boolean; cost: number; usage: Usage };

export class PaidRequests {
  turnCost: number;
  private readonly context: {
    store: Store;
    session: Session;
    settings: Settings;
    models: Pick<ModelAccess, 'message'>;
    signal?: AbortSignal;
    emit: Emit;
  };
  constructor(context: PaidRequests['context'], turnCost = 0) {
    this.context = context;
    this.turnCost = turnCost;
  }

  // Throws with the reason when a request that may cost this much is not allowed by the user's limits. `ways` finds what fits into the
  // money for a turn.
  guard(reserve: number, ways: (room: number) => WayOut[] = () => []) {
    const { store, settings, session } = this.context;
    const blocked = guardMessage(store.spending, settings, reserve, { turnCost: this.turnCost, sessionId: session.id });
    if (blocked) throw new LimitError(blocked, ways(roomForTurn(store.spending, settings, { sessionId: session.id })));
  }

  async send(
    { request, price, inputTokens, reserve, note = '', interruptedNote }: PaidRequest,
    handlers: StreamHandlers = {}
  ): Promise<PaidResult> {
    const { store, session, models, signal, emit } = this.context;
    const meter = new OutputMeter();
    let observed: Usage = {};
    // Saved before sending: a crash must not erase a request that may be billed.
    const usageId = store.spending.record(session.id, request.model, {}, reserve, { estimated: true, note });
    emit('reserve', { id: usageId, amount: reserve });
    const settle = (usage: Usage, cost: number, estimated: boolean, text?: string) => {
      store.spending.update(usageId, usage, cost, estimated, text);
      this.turnCost += cost;
      emit('settle', { id: usageId });
      emit('usage', { cost, ...(estimated || !Object.keys(usage).length ? {} : { tokens: usage }), estimated });
    };
    let result: MessageResult;
    try {
      result = await models.message(
        request,
        meter.watch({
          ...handlers,
          usage: usage => {
            observed = usage;
            handlers.usage?.(usage);
          }
        }),
        signal
      );
    } catch (error) {
      // An error response (any HTTP status) arrives before anything is generated, so nothing was billed. A request that was cut off
      // (Stop, a dropped connection) may have been: it is settled at what is known about it, not at the worst case (see interruptedUsage).
      const rejected = (errorStatus(error) ?? 0) >= 400 && !Object.keys(observed).length;
      const usage = rejected ? {} : interruptedUsage({ observed, inputTokens, outputTokens: meter.tokens });
      const cost = rejected ? 0 : interruptedCost(usage, price, reserve);
      // Where nothing can be charged, there is no amount to compare with a bill later.
      settle(usage, cost, !rejected && !isFree(price), rejected ? undefined : interruptedNote);
      return { ok: false, error, rejected, cost, usage };
    }
    // Some providers say what they charged. That is the truth. The calculation is only as good as the price list.
    const cost = result.cost ?? calculateCost(result.usage, price);
    // The ledger says why there is a row without an answer, and whether it cost anything.
    settle(
      result.usage,
      cost,
      false,
      result.refusal
        ? [
            note,
            `Declined by the model${cost > 0 ? '' : result.cost === 0 ? ', not charged' : ', and the provider did not say what it charged'}`
          ]
            .filter(Boolean)
            .join(' \u00b7 ')
        : undefined
    );
    return { ok: true, result, cost };
  }
}
