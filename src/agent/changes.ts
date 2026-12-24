// The tools that change something: file proposals, commands, and background processes. Each one is shown to the user first,
// unless the approval mode or an allowed command lets it through.
import { reviewReason, validateCommand } from '../project/approval.ts';
import { randomUUID } from 'node:crypto';
import { syntaxProblem } from '../project/checks.ts';
import { previewOutput, runCommand } from '../project/commands.ts';
import { isInstall, isPipInstall, offlineEnvironment, packageReport, withoutScripts } from '../project/packages.ts';
import { applyChange, proposeChange } from '../project/proposal.ts';
import { proposeReplacement } from '../project/replace.ts';
import type { Located } from '../project/folders.ts';
import type { Workspace } from '../project/workspace.ts';
import type { ProcessView } from '../page-data.ts';
import type { Action, Command, CommandPayload, FilePayload, ToolInput } from '../types.ts';
import { errorMessage, isInteger, isText } from '../values.ts';
import type { CodeContext, Decision, ToolHandlers, ToolOutcome } from './turn-context.ts';

const commandLabel = (command: Command) => [command.executable, ...command.args].join(' ');
type CommandRun = Awaited<ReturnType<typeof runCommand>>;
const succeeded = (run: CommandRun) => run.code === 0 && !run.timedOut && !run.cancelled;
const noProcesses = 'Background processes are not available in this app.';
const leftBehind = ', but something that it started may still be running, and this app can neither stop nor read that';
const endOf = ({ code, left }: Pick<ProcessView, 'code' | 'left'>) =>
  (code === null ? 'was stopped' : `ended with exit code ${code}`) + (left ? leftBehind : '');

export class Changes {
  private readonly context: CodeContext;
  // Whether a file was changed since the project check last ran, and how often it ran in this turn.
  private changed = false;
  private checks = 0;
  constructor(context: CodeContext) {
    this.context = context;
  }

  // Network settings and install-script settings for one command. Commands nobody read run with the network made hard to reach.
  private environment(payload: CommandPayload, decision: Decision) {
    return { ...payload.scriptEnv, ...(decision === 'auto' && this.context.settings.offlineAuto !== false ? offlineEnvironment : {}) };
  }
  private run(payload: CommandPayload, root: string, decision: Decision, actionId: string) {
    const { signal, settings, emit } = this.context;
    return runCommand(payload, root, signal, {
      timeout: settings.commandTimeout * 1000,
      env: this.environment(payload, decision),
      onOutput: text => emit('output', { id: actionId, text })
    });
  }
  // What the model gets from a finished command: short output whole, long output as its beginning and end with an id for the rest.
  private describeRun(run: CommandRun) {
    const id = run.output.length > 30000 ? this.context.outputs.keep(this.context.session.id, run.output) : undefined;
    return {
      code: run.code,
      output: previewOutput(run.output, id),
      timedOut: run.timedOut,
      cancelled: run.cancelled,
      ...(id ? { outputId: id, totalCharacters: run.output.length } : {})
    };
  }

  // A change is proposed in the folder its path belongs to, and only where the user allowed changes.
  private writable<T>(where: Located<T>): Located<T> {
    if (where.folder && !where.folder.write) {
      throw new Error(
        `@${where.folder.name} is read only. If you need to change it, call request_folder_access with its path and write: true.`
      );
    }
    return where;
  }
  private async filePayload(name: string, input: ToolInput): Promise<{ payload: FilePayload; target: Workspace }> {
    const { folders } = this.context;
    const where = this.writable(folders.locate(input.path));
    const target = where.workspace;
    let renamed = {};
    if (['rename_file', 'copy_file'].includes(name) && isText(input.new_path)) {
      const to = folders.locate(input.new_path);
      if (to.workspace !== target) {
        throw new Error(`${name} works within one folder. Read the file and use create_file in the other folder instead.`);
      }
      if (to.folder && !to.folder.write) throw new Error(`@${to.folder.name} is read only.`);
      renamed = { new_path: to.path };
    }
    const payload = await proposeChange(target, name, { ...input, path: where.path, ...renamed });
    if (where.folder) payload.folder = where.folder.name;
    return { payload, target };
  }
  private propose(payload: FilePayload): Action {
    // Why this action always needs a person, shown on its card (it is also why auto-accept left it alone).
    const review = reviewReason({ kind: 'file', payload });
    const held = this.context.careful.holds('file');
    if (review) payload.review = review;
    if (held) payload.careful = held;
    return this.context.actions.create('file', payload);
  }
  private async apply(target: Workspace, payload: FilePayload): Promise<string> {
    this.context.signal.throwIfAborted();
    const content = await applyChange(target, payload);
    this.changed = true;
    return content;
  }
  // The same text replaced in many files. Nothing is saved before every file has a decision, so a task that is stopped while the user
  // still thinks about it does not leave half of it behind.
  private async replaceInFiles(input: ToolInput): Promise<ToolOutcome> {
    const { actions, folders } = this.context;
    const { workspace: target, path, folder } = this.writable(folders.locate(isText(input.path) ? input.path.trim() : ''));
    const { changes, left, otherCase } = await proposeReplacement(target, input, path);
    const notes = [
      ...(left.length ? [`Not changed, although the text is in them: ${left.join(', ')}.`] : []),
      ...(otherCase.length ? [`Other upper and lower case, not changed: ${otherCase.slice(0, 20).join(', ')}.`] : [])
    ];
    if (!changes.length) throw new Error(['Nothing to replace: no file has exactly this text.', ...notes].join('\n'));
    const together = { id: randomUUID(), from: String(input.old_text), to: String(input.new_text) };
    const decided = await Promise.all(
      changes.map(async ({ payload, count }) => {
        const action = this.propose({ ...payload, ...(folder ? { folder: folder.name } : {}), together });
        return { action, payload, count, yes: await actions.decide(action) };
      })
    );
    const saved: string[] = [];
    const failed: string[] = [];
    for (const { action, payload, count, yes } of decided) {
      const name = target.prefix + payload.path;
      if (!yes) continue;
      actions.update(action, 'running');
      try {
        actions.update(action, 'completed', await this.apply(target, payload));
        saved.push(`${name} (${count})`);
      } catch (error) {
        actions.update(action, 'failed', errorMessage(error));
        failed.push(`${name}: ${errorMessage(error)}`);
      }
    }
    const rejected = decided.filter(({ yes }) => !yes).map(({ payload }) => target.prefix + payload.path);
    if (rejected.length === decided.length) throw new Error('The user rejected this action.');
    const content = [
      `Replaced in ${saved.length} of ${decided.length} files (places in each): ${saved.join(', ') || 'none'}.`,
      ...(rejected.length ? [`The user rejected the change of: ${rejected.join(', ')}.`] : []),
      ...(failed.length ? [`Not saved:\n${failed.join('\n')}`] : []),
      ...notes
    ].join('\n');
    return { content, failed: !saved.length };
  }
  private async changeFile(name: string, input: ToolInput): Promise<ToolOutcome> {
    const { actions } = this.context;
    const { payload, target } = await this.filePayload(name, input);
    const action = this.propose(payload);
    if (!(await actions.decide(action))) throw new Error('The user rejected this action.');
    actions.update(action, 'running');
    try {
      let content = await this.apply(target, payload);
      // A syntax error caught now saves a test run and a step later. Only problems the edit introduced are mentioned.
      const problem =
        isText(payload.after) && !payload.renameTo && !payload.copyOf
          ? await syntaxProblem(payload.path, payload.after, payload.before)
          : null;
      if (problem) content += `\n[Syntax check after saving found a problem:\n${problem}\nFix it before continuing.]`;
      actions.update(action, 'completed', content);
      return { content };
    } catch (error) {
      actions.update(action, 'failed', errorMessage(error));
      throw error;
    }
  }

  private commandFolder(cwd: unknown): Workspace {
    const { folders, workspace } = this.context;
    if (cwd === undefined || cwd === '') return workspace;
    const where = folders.locate(cwd);
    if (where.path) {
      throw new Error('cwd must be the project or an added folder itself, such as "@name". Pass sub-folders as arguments instead.');
    }
    if (where.folder && !where.folder.write) {
      throw new Error(`Commands run only in folders that allow changes, and @${where.folder.name} is read only.`);
    }
    return where.workspace;
  }
  private async commandPayload(input: unknown, background: boolean): Promise<{ payload: CommandPayload; target: Workspace }> {
    const { folders, session, settings } = this.context;
    validateCommand(input);
    const target = this.commandFolder(input.cwd);
    // Paths in the arguments may point into the project and into added folders that allow changes, without a review.
    const roots = folders.extras.filter(folder => folder.write).map(folder => folder.path);
    // Only what the model may decide. Everything else in the payload is a finding of the app, such as the folders that need no review.
    const { executable, args, reason, cwd } = input;
    const payload: CommandPayload = {
      executable,
      args: [...args],
      reason,
      ...(cwd === undefined ? {} : { cwd }),
      repo: target.root,
      ...(roots.length ? { roots: [session.repo, ...roots] } : {}),
      ...(background ? { background: true } : {})
    };
    // Package installs: install scripts off (unless the user turned that off), and a check of every package name.
    const safer = settings.blockInstallScripts === false ? null : withoutScripts(payload);
    if (safer) {
      payload.args = safer.args;
      if (safer.note) payload.note = safer.note;
      if (Object.keys(safer.env).length) payload.scriptEnv = safer.env;
    }
    if (isInstall(payload) || isPipInstall(payload)) {
      const packages = await packageReport(payload, target.root);
      if (packages.length) payload.packages = packages;
    }
    return { payload, target };
  }
  private async command(input: unknown, background: boolean): Promise<ToolOutcome> {
    const { actions, careful, signal } = this.context;
    if (background && !this.context.processes) throw new Error(noProcesses);
    const { payload, target } = await this.commandPayload(input, background);
    const review = reviewReason({ kind: 'command', payload });
    const held = careful.holds('command');
    if (review) payload.review = review;
    if (held) payload.careful = held;
    const action = actions.create('command', payload);
    const decision = await actions.decide(action);
    if (!decision) throw new Error('The user rejected this action.');
    actions.update(action, 'running');
    try {
      signal.throwIfAborted();
      const outcome = background
        ? await this.startProcess(payload, target, decision)
        : await this.finishCommand(payload, target, decision, action.id);
      actions.update(action, outcome.failed ? 'failed' : 'completed', outcome.content);
      return outcome;
    } catch (error) {
      actions.update(action, 'failed', errorMessage(error));
      throw error;
    }
  }
  private async finishCommand(payload: CommandPayload, target: Workspace, decision: Decision, actionId: string) {
    const run = await this.run(payload, target.root, decision, actionId);
    const content = JSON.stringify({
      ...this.describeRun(run),
      ...(payload.note ? { note: payload.note } : {}),
      ...(decision === 'auto' && this.context.settings.offlineAuto !== false
        ? { network: 'blocked (ran without review); if it needs the internet, say so' }
        : {})
    });
    return { content, failed: !succeeded(run) };
  }
  private async startProcess(payload: CommandPayload, target: Workspace, decision: Decision) {
    const { processes, session, signal } = this.context;
    if (!processes) throw new Error(noProcesses);
    const started = await processes.start(session.id, payload, target.root, this.environment(payload, decision));
    // A moment for the first lines (a port number, an early error) so the model does not have to ask right away.
    const first = await processes.read(session.id, started.id, { waitMs: 3000, signal });
    const state = first.running ? 'It is running.' : `It already ${endOf(first)}.`;
    const content = `Started background process ${started.id}: ${started.command}\n${state} Output so far:\n${first.output || '(none yet)'}`;
    return { content, failed: !first.running && first.code !== 0 };
  }
  private async readProcess(input: ToolInput): Promise<string> {
    const { processes, session, signal, emit } = this.context;
    if (!processes) throw new Error(noProcesses);
    if (input.id === undefined || input.id === '') {
      const list = processes.list(session.id);
      return list.length
        ? list.map(item => `${item.id} · ${item.running ? 'running' : endOf(item)} · ${item.command}`).join('\n')
        : 'No background processes in this conversation.';
    }
    const waitMs = isInteger(input.wait_seconds) ? Math.min(30, Math.max(0, input.wait_seconds)) * 1000 : 0;
    if (waitMs) emit('status', { text: 'Waiting for process output…' });
    const result = await processes.read(session.id, input.id, { waitMs, signal });
    const state = result.running ? 'running' : endOf(result);
    const lines = [`[${result.id} · ${state} · ${result.command}]`];
    if (result.skipped) lines.push(`[${result.skipped.toLocaleString('en-US')} earlier characters were skipped.]`);
    return [...lines, result.output || '(no new output)'].join('\n');
  }
  private async stopProcess(input: ToolInput): Promise<string> {
    const { processes, session } = this.context;
    if (!processes) throw new Error(noProcesses);
    const item = processes.own(session.id, input.id);
    if (!item.running) return `Process ${item.id} had already ${endOf(item)}.`;
    const stopped = await processes.stop(item.id);
    return stopped?.left ? `Process ${item.id} ${endOf(stopped)}.` : `Stopped process ${item.id}.`;
  }

  // The user's project check (set from a finished command in Activity), run when the model ends a turn after changing files.
  // It needs no approval: the user chose that exact command. A failure goes back to the model, at most twice per turn.
  // Returns what to tell the model, or null when there is nothing to fix.
  async projectCheck(): Promise<string | null> {
    const { settings, session, careful, actions, emit, signal } = this.context;
    const check = settings.checkCommands?.[session.repo];
    if (!check || !this.changed || this.checks >= 2) return null;
    this.changed = false;
    this.checks++;
    const held = careful.holds('command');
    const payload: CommandPayload = {
      executable: check.executable,
      args: [...check.args],
      reason: "Project check after the model's changes (you set it up).",
      repo: session.repo,
      check: true,
      ...(held ? { careful: held } : {})
    };
    const action = actions.create('command', payload);
    // In careful mode the check waits like any command. Otherwise it runs at once, with the network made hard to reach.
    const decision = held ? await actions.decide(action) : 'auto';
    if (!decision) {
      emit('notice', { text: 'The project check was skipped.' });
      return null;
    }
    actions.update(action, 'running');
    emit('status', { text: `Running the project check: ${commandLabel(check)}` });
    let run: CommandRun;
    try {
      run = await this.run(payload, session.repo, decision, action.id);
    } catch (error) {
      actions.update(action, 'failed', errorMessage(error));
      emit('notice', { text: `The project check could not run: ${errorMessage(error)}` });
      return null;
    }
    const shown = this.describeRun(run);
    const passed = succeeded(run);
    actions.update(action, passed ? 'completed' : 'failed', JSON.stringify(shown));
    signal.throwIfAborted();
    emit('notice', {
      text: passed
        ? `Project check passed: ${commandLabel(check)}`
        : `Project check failed: ${commandLabel(check)}. The model gets the output to fix it.`
    });
    if (passed) return null;
    const tail = run.output.length > 8000 ? `[…]\n${run.output.slice(-8000)}` : run.output;
    const ending = run.timedOut ? 'timed out' : `failed with exit code ${run.code}`;
    const whole = shown.outputId ? ` The full output is read_command_output id "${shown.outputId}".` : '';
    return [
      `[Automatic project check after your changes: \`${commandLabel(check)}\` ${ending}.${whole}]`,
      tail,
      '[Fix it if your changes caused it. If it failed before your changes or is unrelated, say so briefly and stop.]'
    ].join('\n');
  }

  handlers(): ToolHandlers {
    const file = (name: string): ToolHandlers => ({ [name]: input => this.changeFile(name, input) });
    return {
      ...file('edit_file'),
      ...file('create_file'),
      ...file('delete_file'),
      ...file('rename_file'),
      ...file('copy_file'),
      ...file('create_directory'),
      replace_in_files: input => this.replaceInFiles(input),
      run_command: (_input, call) => this.command(call.input, false),
      start_process: (_input, call) => this.command(call.input, true),
      read_process_output: input => this.readProcess(input),
      stop_process: input => this.stopProcess(input),
      read_command_output: input =>
        this.context.outputs.read(this.context.session.id, input.id, { offset: input.offset, limit: input.limit, contains: input.contains })
    };
  }
}
