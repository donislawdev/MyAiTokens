// Long-running commands, such as development servers and watchers. Unlike run_command, a process keeps running after the
// step that started it: until the model or the user stops it, its conversation is deleted, a time limit passes, or the app
// shuts down. Its output is kept in a bounded buffer that the model reads in pieces, so a chatty server cannot flood the context.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { commandLine, launch, notFound, readText, safeEnvironment, watchEnd } from './commands.ts';
import type { ProcessOutput, ProcessView } from '../page-data.ts';
import type { Command } from '../types.ts';

interface ProcessItem {
  id: string;
  sessionId: string;
  executable: string;
  args: string[];
  root: string;
  started: string;
  running: boolean;
  code: number | null;
  ended: string | null;
  left: boolean;
  output: string;
  dropped: number;
  read: number;
  ending: ReturnType<typeof watchEnd>;
  waiters: Set<() => void>;
  timer?: NodeJS.Timeout;
}

export class Processes {
  readonly perSession: number;
  total: number;
  readonly maxRuntime: number;
  readonly buffer: number;
  items = new Map<string, ProcessItem>();
  constructor({ perSession = 5, total = 12, maxRuntime = 12 * 3600 * 1000, buffer = 200000 } = {}) {
    this.perSession = perSession;
    this.total = total;
    this.maxRuntime = maxRuntime;
    this.buffer = buffer;
  }
  running(sessionId?: string) {
    return [...this.items.values()].filter(item => item.running && (!sessionId || item.sessionId === sessionId));
  }
  async start(sessionId: string, command: Command, root: string, env: Record<string, string> = {}) {
    if (this.running(sessionId).length >= this.perSession) {
      throw new Error(`A conversation can run at most ${this.perSession} background processes. Stop one first (stop_process).`);
    }
    if (this.running().length >= this.total) throw new Error(`At most ${this.total} background processes can run at once. Stop one first.`);
    const { executable, args } = await commandLine(command, root);
    let child: ChildProcess;
    try {
      child = launch(executable, args, { cwd: root, env: { ...safeEnvironment(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      throw notFound(error, command.executable);
    }
    const finish = (left: boolean) => {
      if (!item.running) return;
      Object.assign(item, { running: false, code: child.exitCode, ended: new Date().toISOString(), left });
      clearTimeout(item.timer);
      for (const wake of item.waiters) wake();
    };
    const item: ProcessItem = {
      id: randomBytes(4).toString('hex'),
      sessionId,
      executable: command.executable,
      args: [...command.args],
      root,
      started: new Date().toISOString(),
      running: true,
      code: null,
      ended: null,
      left: false,
      output: '',
      dropped: 0,
      read: 0,
      ending: watchEnd(child, () => finish(true)),
      waiters: new Set()
    };
    const append = (text: string) => {
      item.ending.heard();
      item.output += text;
      if (item.output.length > this.buffer) {
        const cut = item.output.length - this.buffer;
        item.output = item.output.slice(cut);
        item.dropped += cut;
      }
      for (const wake of item.waiters) wake();
    };
    for (const stream of [child.stdout, child.stderr]) if (stream) readText(stream, append);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
    } catch (error) {
      throw notFound(error, command.executable);
    }
    child.on('error', () => {});
    child.on('close', () => finish(false));
    item.timer = setTimeout(() => this.stop(item.id), this.maxRuntime);
    item.timer.unref?.();
    this.items.set(item.id, item);
    // Finished processes are kept for a while so their last output can still be read. The oldest ones are forgotten.
    const finished = [...this.items.values()].filter(entry => !entry.running);
    for (const old of finished.slice(0, Math.max(0, finished.length - 20))) this.items.delete(old.id);
    return this.brief(item);
  }
  brief(item: ProcessItem): ProcessView {
    return {
      id: item.id,
      sessionId: item.sessionId,
      command: [item.executable, ...item.args].join(' '),
      root: item.root,
      started: item.started,
      running: item.running,
      code: item.code,
      ended: item.ended,
      left: item.left
    };
  }
  own(sessionId: string, id: unknown) {
    const item = this.items.get(String(id));
    if (item?.sessionId !== sessionId) throw new Error(`There is no background process "${id}" in this conversation.`);
    return item;
  }
  // The output since the model last read it, at most `limit` characters (the newest). With waitMs, waits for new output or the end.
  async read(
    sessionId: string,
    id: unknown,
    { waitMs = 0, limit = 20000, signal }: { waitMs?: number; limit?: number; signal?: AbortSignal } = {}
  ) {
    const item = this.own(sessionId, id);
    const position = () => item.dropped + item.output.length;
    if (waitMs > 0 && item.running && position() === item.read) await this.news(item, waitMs, signal);
    const from = Math.max(item.read, item.dropped);
    let text = item.output.slice(from - item.dropped);
    const missed = item.read < item.dropped ? item.dropped - item.read : 0;
    const clipped = text.length > limit ? text.length - limit : 0;
    if (clipped) text = text.slice(-limit);
    item.read = position();
    return { ...this.brief(item), output: text, skipped: missed + clipped };
  }
  // Waits for new output or the end, at most `waitMs`.
  private news(item: ProcessItem, waitMs: number, signal?: AbortSignal) {
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        item.waiters.delete(done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      item.waiters.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  // Everything still in the buffer, for the person looking at it. Does not move the model's reading position.
  output(id: unknown): ProcessOutput | null {
    const item = this.items.get(String(id));
    return item ? { ...this.brief(item), output: item.output, dropped: item.dropped } : null;
  }
  // Ends when the process is over. That takes seconds at most: what the process left behind is not waited for.
  async stop(id: unknown): Promise<ProcessView | null> {
    const item = this.items.get(String(id));
    if (!item) return null;
    if (item.running) item.ending.stop();
    while (item.running) await this.news(item, 1000);
    return this.brief(item);
  }
  list(sessionId: string) {
    return [...this.items.values()].filter(item => item.sessionId === sessionId).map(item => this.brief(item));
  }
  stopSession(sessionId: string) {
    for (const item of this.running(sessionId)) item.ending.stop();
  }
  stopAll() {
    for (const item of this.running()) item.ending.stop();
  }
}
