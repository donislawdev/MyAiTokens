// Starting programs: always directly, never through a shell, without the app's own secrets, and with limited output.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { validateCommand } from './approval.ts';
import { verifyRoot } from './paths.ts';
import { errorCode } from '../values.ts';
import type { Command } from '../types.ts';

// Commands get only the variables they need to run, never the API key or other secrets of this app.
export function safeEnvironment(from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(from)) {
    if (/^(path|pathext|systemroot|windir|comspec|temp|tmp|home|userprofile|homedrive|homepath|appdata|localappdata|programfiles|programfiles\(x86\)|systemdrive|lang|lc_all)$/i.test(key)) environment[key] = value;
  }
  return environment;
}
// What a program of the desktop, such as the browser or the keyring, needs to find the screen and the user's own settings. Never everything:
// the keys from .env are in the environment of this program.
export function desktopEnvironment(from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const desktop = Object.entries(from).filter(([name]) => /^(display|wayland_display|xauthority|dbus_session_bus_address|desktop_session|browser|user|logname|shell|xdg_\w+)$/i.test(name));
  return { ...safeEnvironment(from), ...Object.fromEntries(desktop) };
}
// Stops a command together with everything it started (on Windows, a dev server's child processes too).
export function killTree(child: ChildProcess) {
  if (child.pid && process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
  else child.kill('SIGKILL');
}

// Passes on what a program writes, as text. A letter of several bytes can arrive in two pieces, so each stream keeps the unfinished one.
export function readText(stream: Readable, use: (text: string) => void) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  stream.on('data', (chunk: Buffer) => use(decoder.decode(chunk, { stream: true })));
  stream.on('end', () => use(decoder.decode()));
}

export const cutNote = '\n[Output truncated]';
// options.tail also keeps the last that many characters once maxBytes is reached (the end of a long test run is where the
// failures are); the result then has `rest` and `total`. options.live limits how much is streamed to onOutput. options.errorsApart puts what the
// program writes to its error stream into `errors` instead of `output`. options.input is what the program can read; without it there is nothing.
export interface CaptureOptions { tail?: number; live?: number; env?: Record<string, string | undefined>; errorsApart?: boolean; input?: string }
export interface CaptureResult { code: number | null; output: string; errors: string; cut: boolean; timedOut: boolean; cancelled: boolean; rest: string; total: number }
export function capture(executable: string, args: string[], cwd: string, timeout = 60000, maxBytes = 64000, signal?: AbortSignal, onOutput?: (text: string) => void, options: CaptureOptions = {}): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    let output = '', errors = '', truncated = false, timedOut = false, rest = '', total = 0, live = 0;
    const tail = options.tail || 0, liveLimit = options.live ?? maxBytes;
    const child = spawn(executable, args, { cwd, env: { ...safeEnvironment(), ...(options.env || {}) }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {}); // The program may end without reading it.
    child.stdin.end(options.input);
    const append = (text: string) => {
      total += text.length;
      const room = Math.max(0, maxBytes - output.length);
      output += text.slice(0, room);
      if (text.length > room) { truncated = true; if (tail) rest = (rest + text.slice(room)).slice(-tail); }
      if (live < liveLimit) { const part = text.slice(0, liveLimit - live); live += part.length; onOutput?.(part); }
    };
    readText(child.stdout, append);
    readText(child.stderr, options.errorsApart ? text => { errors = (errors + text).slice(0, 20000); } : append);
    const kill = () => killTree(child);
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
    const abort = () => kill();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) kill();
    child.on('error', error => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      // With `tail` the caller joins the two parts itself; without it the text only says that it was cut.
      resolve({ code, output: !tail && truncated ? `${output}${cutNote}` : output, errors, cut: truncated, rest, total, timedOut, cancelled: !!signal?.aborted });
    });
  });
}

// Git as the app itself uses it. Its warnings stay out of the output, where one could end up in the middle of a list of files.
// `output` is only what Git answered, and `cut` says whether there was more of it.
// Its language is fixed: the app reads a few of its messages, and without a UTF-8 locale Git does not know that "Ż" and "ż" are one letter.
const gitLanguage = { LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' };
export async function git(args: string[], root: string, timeout = 60000, maxBytes = 2e6, input?: string): Promise<{ code: number | null; output: string; cut: boolean; errors: string }> {
  const { code, output, cut, errors } = await capture('git', args, root, timeout, maxBytes, undefined, undefined, { errorsApart: true, env: gitLanguage, input });
  return { code, output: cut ? output.slice(0, -cutNote.length) : output, cut, errors };
}

// The program and arguments that are really started. On Windows npm and npx are scripts, so they run through Node itself.
export async function commandLine(input: Command, root: string): Promise<Command> {
  validateCommand(input);
  await verifyRoot(root);
  let executable = input.executable, args = input.args;
  if (['npm', 'npx'].includes(executable) && process.platform === 'win32') {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${executable}-cli.js`);
    await fs.access(cli);
    executable = process.execPath;
    args = [cli, ...args];
  } else if (executable === 'node') executable = process.execPath;
  return { executable, args };
}
export function notFound(error: unknown, executable: string): unknown {
  if (errorCode(error) !== 'ENOENT') return error;
  const script = process.platform === 'win32' && ['pnpm', 'yarn'].includes(executable);
  return new Error(`${executable} was not found. ${script ? `On Windows, ${executable} installed through npm is a script that cannot run without a shell. Run it through npx instead: executable "npx", args ["${executable}", …].` : 'Check that it is installed and on PATH.'}`);
}
// What the model receives of a command's output: all of it when short, otherwise the beginning and the end, where errors and
// summaries are. The whole text is returned as `full` so the caller can keep it for read_command_output.
export const outputPreview = { head: 4000, tail: 24000 };
export function previewOutput(text: string, id?: string): string {
  if (text.length <= outputPreview.head + outputPreview.tail + 2000) return text;
  const skipped = text.length - outputPreview.head - outputPreview.tail;
  return `${text.slice(0, outputPreview.head)}\n[… ${skipped.toLocaleString('en-US')} characters skipped${id ? `. Call read_command_output with id "${id}" and an offset or contains to see them` : ''} …]\n${text.slice(-outputPreview.tail)}`;
}
// options.timeout is in milliseconds (5 seconds to 30 minutes); options.onOutput receives live output.
export interface RunOptions { timeout?: unknown; onOutput?: (text: string) => void; env?: Record<string, string> }
export async function runCommand(input: Command, root: string, signal?: AbortSignal, options: RunOptions = {}) {
  const { executable, args } = await commandLine(input, root);
  const timeout = Math.min(1800000, Math.max(5000, Number(options.timeout) || 60000));
  let result: CaptureResult;
  try { result = await capture(executable, args, root, timeout, 1e6, signal, options.onOutput, { tail: 1e6, live: 200000, env: options.env }); }
  catch (error) { throw notFound(error, input.executable); }
  const lost = result.total - result.output.length - result.rest.length;
  const full = result.rest ? `${result.output}${lost > 0 ? `\n[… ${lost.toLocaleString('en-US')} characters in the middle were not kept …]\n` : ''}${result.rest}` : result.output;
  return { code: result.code, output: full, timedOut: result.timedOut, cancelled: result.cancelled, total: result.total };
}
