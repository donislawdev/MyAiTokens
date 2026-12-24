// Actions waiting for the user. The agent stops at each one until the user answers, time runs out, or the task is stopped.
import type { Approve, Decision } from '../agent/turn-context.ts';
import { addRule, autoApproves, needsManualReview } from '../project/approval.ts';
import { aroundChange } from '../project/proposal.ts';
import type { Store } from '../data/store.ts';
import type { ActionView } from '../page-data.ts';
import type { Action, ActionPayloads, Emit } from '../types.ts';
import { isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';

// An action as the page gets it. "Always allow" is only offered for commands that may be remembered. Of a large file only the part around
// the changes is sent: a conversation can hold hundreds of changes, each with the whole file before and after.
export function forPage(action: Action): ActionView {
  if (action.kind === 'command' && action.status === 'pending') {
    return { ...action, canRemember: !needsManualReview(action.payload) && !action.payload.careful };
  }
  if (action.kind === 'mcp' && action.status === 'pending') return { ...action, canRemember: mayRemember(action.payload) };
  if (action.kind !== 'file' || action.payload.before === null || action.payload.after === null) return action;
  const part = aroundChange(action.payload.before, action.payload.after);
  return part ? { ...action, payload: { ...action.payload, ...part } } : action;
}

const mayRemember = ({ review, careful }: ActionPayloads['mcp']) => !review && !careful;
type AllowTool = (server: string, tool: string) => void;

export class Approvals {
  private readonly store: Store;
  private readonly allowTool: AllowTool;
  private readonly waiting = new Map<string, (decision: Decision) => void>();
  constructor(store: Store, allowTool: AllowTool) {
    this.store = store;
    this.allowTool = allowTool;
  }

  forRun(emit: Emit): Approve {
    const { store, waiting } = this;
    return (action, signal) =>
      new Promise(resolve => {
        const settings = store.settings();
        // Auto-accept applies only to the kinds the user chose. Web access requests always ask.
        // 'auto' instead of true, so the agent knows nobody read it (such commands run with the network made harder to reach).
        if (!signal.aborted && autoApproves(settings.autoApprove, action, settings.commandRules)) {
          resolve('auto');
          return;
        }
        const decide = (decision: Decision) => {
          if (!waiting.delete(action.id)) return; // Already decided.
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          if (decision === false) {
            store.actions.setStatus(
              action.id,
              'rejected',
              action.kind === 'question' ? 'Not answered.' : 'Rejected, cancelled, or approval timed out.'
            );
            emit('action', { ...action, status: 'rejected' });
          }
          resolve(decision);
        };
        const cancel = () => decide(false);
        const timer = setTimeout(cancel, settings.approvalTimeout * 60000);
        waiting.set(action.id, decide);
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        else emit('action', action);
      });
  }

  // The user's answer from the page: yes, no, "always allow this command", or the text of an answer to a question.
  answer(id: string, input: JsonObject) {
    if (typeof input.approved !== 'boolean') throw fail('Provide an approval decision.');
    const decide = this.waiting.get(id);
    const action = this.store.actions.get(id);
    if (!decide) throw fail('This action is no longer waiting for approval.', 409);
    if (input.approved && action?.kind === 'question') {
      const answer = isText(input.answer) ? input.answer.trim() : '';
      if (!answer || answer.length > 4000) throw fail('Write an answer of at most 4,000 characters.');
      decide(answer);
      return;
    }
    if (input.always === true) this.remember(action, input.approved);
    decide(input.approved);
    if (input.all === true) for (const other of this.waitingWith(action)) this.waiting.get(other)?.(input.approved);
  }
  // "Always allow" remembers this exact command for this project, or the tool of an MCP server for every conversation. What always needs review
  // cannot be remembered.
  private remember(action: Action | undefined, approved: boolean) {
    if (approved && action?.kind === 'mcp' && mayRemember(action.payload)) {
      this.allowTool(action.payload.server, action.payload.tool);
      return;
    }
    if (!approved || action?.kind !== 'command' || needsManualReview(action.payload)) {
      throw fail('This cannot be allowed permanently.');
    }
    const settings = this.store.settings();
    this.store.saveSettings({ ...settings, commandRules: addRule(settings.commandRules, action.payload.repo, action.payload) });
  }
  // The other files in which the same text is replaced: "Save all" and "Reject all" answer for them too.
  private waitingWith(action: Action | undefined): string[] {
    const together = (of: Action | undefined) => (of?.kind === 'file' ? of.payload.together?.id : undefined);
    const id = together(action);
    return id ? [...this.waiting.keys()].filter(key => together(this.store.actions.get(key)) === id) : [];
  }
}
