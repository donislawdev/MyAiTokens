// Starting programs: always directly, never through a shell, without the app's own secrets, and with limited output.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { validateCommand } from './approval.ts';
import { verifyRoot } from './paths.ts';
import { findProgram } from './programs.ts';
import { nodeCommand } from './runtime.ts';
import { errorCode, windowsFolder } from '../values.ts';
import type { Command } from '../types.ts';

// Commands get only the variables they need to run, never the API key or other secrets of this app.
export function safeEnvironment(from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(from)) {
    if (
      /^(path|pathext|systemroot|windir|comspec|temp|tmp|home|userprofile|homedrive|homepath|appdata|localappdata|programfiles|programfiles\(x86\)|systemdrive|lang|lc_all)$/i.test(
        key
      )
    ) {
      environment[key] = value;
    }
  }
  return environment;
}
// What a program of the desktop, such as the browser or the keyring, needs to find the screen and the user's own settings. Never everything:
// the keys from .env are in the environment of this program.
export function desktopEnvironment(from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const desktop = Object.entries(from).filter(([name]) =>
    /^(display|wayland_display|xauthority|dbus_session_bus_address|desktop_session|browser|user|logname|shell|xdg_\w+)$/i.test(name)
  );
  return { ...safeEnvironment(from), ...Object.fromEntries(desktop) };
}
const windows = process.platform === 'win32';
// Starts a program so that killTree can stop it with everything it starts: outside of Windows it gets a group of processes of its own.
export function launch(executable: string, args: string[], options: SpawnOptions): ChildProcess {
  // Nothing leads here on a phone, and nothing may.
  if (process.platform === 'android') throw new Error('On a phone, the app cannot start other programs.');
  return spawn(findProgram(executable), args, { ...options, shell: false, windowsHide: true, detached: !windows });
}
// Stops a command together with everything it started, such as the server behind `npm run dev`.
function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (windows) {
    // What it started can only be found through it. After its end, Windows may have given its number to a program that has nothing to do with it.
    if (child.exitCode !== null || child.signalCode !== null) return;
    const tool = path.join(windowsFolder(), 'System32', 'taskkill.exe');
    spawn(tool, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => child.kill())
      .on('exit', code => {
        if (code) child.kill();
      });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

// Milliseconds without output after a program has ended or was stopped, until nobody waits any longer for what it left behind.
const quiet = 3000;
// What a program starts can keep its output open, and would keep everyone waiting for as long as it runs. So its output is let go when nothing
// has come for a while after its end, and `abandoned` is called. After `stop` even a talkative helper gets no more time.
export function watchEnd(child: ChildProcess, abandoned: () => void) {
  let patience: NodeJS.Timeout | undefined;
  let stopped = false;
  let closed = false;
  const wait = () => {
    clearTimeout(patience);
    patience = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      abandoned();
    }, quiet);
  };
  child.on('exit', () => {
    if (!stopped) wait();
  });
  // An error is not the end: it can also say that the program could not be stopped.
  child.on('close', () => {
    closed = true;
    clearTimeout(patience);
  });
  return {
    heard: () => {
      if (patience && !stopped) wait();
    },
    stop: () => {
      if (closed) return;
      killTree(child);
      if (!stopped) wait();
      stopped = true;
    }
  };
}

// Passes on what a program writes, as text. A letter of several bytes can arrive in two pieces, so each stream keeps the unfinished one.
export function readText(stream: Readable, use: (text: string) => void) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  stream.on('data', (chunk: Buffer) => use(decoder.decode(chunk, { stream: true })));
  stream.on('end', () => use(decoder.decode()));
}

export const cutNote = '\n[Output truncated]';
// options.tail also keeps the last that many characters once maxBytes is reached (the end of a long test run is where the
// failures are). The result then has `rest` and `total`. options.live limits how much is streamed to onOutput. options.errorsApart puts what the
// program writes to its error stream into `errors` instead of `output`. options.input is what the program can read. Without it there is nothing.
interface CaptureOptions {
  timeout?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
  tail?: number;
  live?: number;
  env?: Record<string, string | undefined>;
  errorsApart?: boolean;
  input?: string;
}
// `left`: the program has ended, and something that it started is still running.
interface CaptureResult {
  code: number | null;
  output: string;
  errors: string;
  cut: boolean;
  timedOut: boolean;
  cancelled: boolean;
  left: boolean;
  rest: string;
  total: number;
}
export function capture(executable: string, args: string[], cwd: string, options: CaptureOptions = {}): Promise<CaptureResult> {
  const { timeout = 60000, maxBytes = 64000, signal, onOutput } = options;
  return new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    let truncated = false;
    let timedOut = false;
    let rest = '';
    let total = 0;
    let live = 0;
    let left = false;
    const tail = options.tail || 0;
    const liveLimit = options.live ?? maxBytes;
    const child = launch(executable, args, { cwd, env: { ...safeEnvironment(), ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout || !stderr) throw new Error('The program has no output.'); // TypeScript cannot know that the three pipes above are there.
    stdin.on('error', () => {}); // The program may end without reading it.
    stdin.end(options.input);
    const ending = watchEnd(child, () => {
      left = true;
      end();
    });
    const append = (text: string) => {
      ending.heard();
      total += text.length;
      const room = Math.max(0, maxBytes - output.length);
      output += text.slice(0, room);
      if (text.length > room) {
        truncated = true;
        if (tail) rest = (rest + text.slice(room)).slice(-tail);
      }
      if (live < liveLimit) {
        const part = text.slice(0, liveLimit - live);
        live += part.length;
        onOutput?.(part);
      }
    };
    readText(stdout, append);
    readText(
      stderr,
      options.errorsApart
        ? text => {
            errors = (errors + text).slice(0, 20000);
          }
        : append
    );
    const timer = setTimeout(() => {
      timedOut = true;
      ending.stop();
    }, timeout);
    signal?.addEventListener('abort', ending.stop, { once: true });
    if (signal?.aborted) ending.stop();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', ending.stop);
    };
    // With `tail` the caller joins the two parts itself. Without it the text only says that it was cut.
    const end = () => {
      done();
      resolve({
        code: child.exitCode,
        output: !tail && truncated ? `${output}${cutNote}` : output,
        errors,
        cut: truncated,
        rest,
        total,
        timedOut,
        cancelled: !!signal?.aborted,
        left
      });
    };
    child.on('error', error => {
      done();
      reject(error);
    });
    child.on('close', end);
  });
}

// The program and arguments that are really started.
export async function commandLine(input: Command, root: string): Promise<Command> {
  validateCommand(input);
  await verifyRoot(root);
  return nodeCommand(input);
}
function howToGet(executable: string): string {
  if (process.platform === 'win32' && ['pnpm', 'yarn'].includes(executable)) {
    return `On Windows, ${executable} installed through npm is a script that cannot run without a shell. Run it through npx instead: executable "npx", args ["${executable}", …].`;
  }
  if (executable === 'npm' || executable === 'npx') {
    return 'It comes with Node.js, which does not seem to be installed on this computer: https://nodejs.org';
  }
  return 'Check that it is installed and on PATH.';
}
export const notFound = (error: unknown, executable: string): unknown =>
  errorCode(error) === 'ENOENT' ? new Error(`${executable} was not found. ${howToGet(executable)}`) : error;
// What the model receives of a command's output: all of it when short, otherwise the beginning and the end, where errors and
// summaries are. The whole text is returned as `full` so the caller can keep it for read_command_output.
const outputPreview = { head: 4000, tail: 24000 };
export function previewOutput(text: string, id?: string): string {
  if (text.length <= outputPreview.head + outputPreview.tail + 2000) return text;
  const skipped = text.length - outputPreview.head - outputPreview.tail;
  return `${text.slice(0, outputPreview.head)}\n[… ${skipped.toLocaleString('en-US')} characters skipped${id ? `. Call read_command_output with id "${id}" and an offset or contains to see them` : ''} …]\n${text.slice(-outputPreview.tail)}`;
}
// options.timeout is in milliseconds (5 seconds to 30 minutes). options.onOutput receives live output.
interface RunOptions {
  timeout?: unknown;
  onOutput?: (text: string) => void;
  env?: Record<string, string>;
}
export async function runCommand(input: Command, root: string, signal?: AbortSignal, options: RunOptions = {}) {
  const { executable, args } = await commandLine(input, root);
  const timeout = Math.min(1800000, Math.max(5000, Number(options.timeout) || 60000));
  let result: CaptureResult;
  try {
    result = await capture(executable, args, root, {
      timeout,
      maxBytes: 1e6,
      signal,
      onOutput: options.onOutput,
      tail: 1e6,
      live: 200000,
      env: options.env
    });
  } catch (error) {
    throw notFound(error, input.executable);
  }
  const lost = result.total - result.output.length - result.rest.length;
  const full = result.rest
    ? `${result.output}${lost > 0 ? `\n[… ${lost.toLocaleString('en-US')} characters in the middle were not kept …]\n` : ''}${result.rest}`
    : result.output;
  return {
    code: result.code,
    output:
      result.left && !result.timedOut && !result.cancelled
        ? `${full}\n[The command has ended. Something that it started is still running, and its output is not read any more.]`
        : full,
    timedOut: result.timedOut,
    cancelled: result.cancelled,
    total: result.total
  };
}
