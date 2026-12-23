// Proposals and questions to the user: saved, shown on a card, decided, and finished with a result.
import type { Store } from '../data/store.ts';
import type { Action, ActionKind, ActionPayloads, ActionStatus, Emit, Session } from '../types.ts';
import type { Approve, Decision } from './turn-context.ts';

export class Actions {
  private readonly context: { store: Store; session: Session; emit: Emit; signal: AbortSignal; approve: Approve };
  constructor(context: Actions['context']) {
    this.context = context;
  }
  create<K extends ActionKind>(kind: K, payload: ActionPayloads[K]): Action {
    return this.context.store.actions.add(this.context.session.id, kind, payload) as Action;
  }
  decide(action: Action): Promise<Decision> {
    return this.context.approve(action, this.context.signal);
  }
  update(action: Action, status: ActionStatus, result?: string) {
    this.context.store.actions.setStatus(action.id, status, result);
    this.context.emit('action', { ...action, status, ...(result === undefined ? {} : { result }) });
  }
}
