// Which proposals a person must read, and which may be applied on their own in the auto-accept modes.
import path from 'node:path';
import os from 'node:os';
import { isInstall } from './packages.ts';
import { hiddenText, isInside, looksSecret, mentionsHostsFile, mentionsPasswordVault, secretPathArg } from '../safety.ts';
import { isObject, isText, textsIn } from '../values.ts';
import type { Action, ActionPayloads, ApprovalMode, Command, CommandPayload, FilePayload } from '../types.ts';

// The usual programs the model may ask to run. Each one is started directly, never through a shell, so arguments cannot chain commands.
// Any other plain program name (rg, make, curl, bash, docker) can be asked for too, but it is always read by a person first.
export const executables = [
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python',
  'pytest',
  'git',
  'cargo',
  'go',
  'dotnet',
  'powershell',
  'pwsh'
];
// A shell, or a tool that downloads and runs packages, always needs a person to read the command first.
const reviewedExecutables = new Set([
  'npx',
  'powershell',
  'pwsh',
  'cmd',
  'bash',
  'sh',
  'zsh',
  'fish',
  'wsl',
  'cscript',
  'wscript',
  'mshta'
]);
export function validateCommand(input: unknown): asserts input is Command & { reason: string; cwd?: string } {
  if (!isObject(input)) throw new Error('Invalid command.');
  // A plain program name only: a path (./run.exe, C:\tools\x.exe) or an option-like word is never started.
  if (typeof input.executable !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(input.executable)) {
    throw new Error('Unsupported executable: give a plain program name such as rg, make, or docker, without a path.');
  }
  // Password databases are off limits for commands entirely: such a command is refused before anyone is asked to approve it.
  if (Array.isArray(input.args) && input.args.some(mentionsPasswordVault)) {
    throw new Error(
      'This command mentions a password database (KeePass .kdbx, .kdb, or .keyx). The model cannot run commands on password databases, not even with approval. Ask the user to do this part themselves.'
    );
  }
  if (
    Array.isArray(input.args) &&
    input.args.some(arg => isText(arg) && [arg, path.win32.normalize(arg), path.posix.normalize(arg)].some(mentionsHostsFile))
  ) {
    throw new Error(
      'This command mentions the system hosts file. The model cannot run commands on it, not even with approval. If a change is really needed, explain it and leave it to the user.'
    );
  }
  if (
    !Array.isArray(input.args) ||
    input.args.length > 50 ||
    input.args.some(arg => typeof arg !== 'string' || arg.length > 4000 || arg.includes('\0'))
  ) {
    throw new Error('Invalid command arguments.');
  }
  if (typeof input.reason !== 'string' || input.reason.length > 2000) throw new Error('A short command reason is required.');
  if (input.cwd !== undefined && (typeof input.cwd !== 'string' || input.cwd.length > 1000)) throw new Error('Invalid working directory.');
}

// What is given to a tool of an MCP server. Such a tool can read files as well, so the strictest rules for commands are true for it too.
export function validateServerInput(input: unknown) {
  const texts = textsIn(input);
  if (texts.some(mentionsPasswordVault)) {
    throw new Error(
      'This call mentions a password database (KeePass .kdbx, .kdb, or .keyx). The tools of MCP servers cannot be used on password databases, not even with approval. Ask the user to do this part themselves.'
    );
  }
  if (texts.some(text => [text, path.win32.normalize(text), path.posix.normalize(text)].some(mentionsHostsFile))) {
    throw new Error(
      'This call mentions the system hosts file. The tools of MCP servers cannot be used on it, not even with approval. If a change is really needed, explain it and leave it to the user.'
    );
  }
}
function serverReviewReason({ input }: ActionPayloads['mcp']): string | null {
  const texts = textsIn(input);
  const secretFile = texts.find(secretPathArg);
  if (secretFile !== undefined)
    return `"${secretFile.slice(0, 200)}" names a file that holds secrets (.env, keys, credentials), so you always decide.`;
  if (texts.some(looksSecret)) return 'A value looks like a password, key, or access token. Secrets must never be sent anywhere.';
  const hidden = hiddenText(texts.join('\n'));
  return hidden ? `The values have characters that people cannot see (${Object.keys(hidden.counts).join(', ')}).` : null;
}

// Arguments that always need a human decision, even in "auto-accept all" mode.
// This list reduces risk but cannot make auto-run safe: `node script.js` or `npm test`
// can still execute whatever code the model has just written.
const alwaysReview = new Set([
  'push',
  'reset',
  'clean',
  'rebase',
  'checkout',
  'restore',
  'switch',
  'rm',
  'branch',
  'stash',
  'remote',
  'config',
  'filter-branch',
  'gc',
  'prune',
  'reflog',
  'update-ref',
  'submodule',
  'apply',
  'am',
  'cherry-pick',
  'merge',
  'pull',
  'fetch',
  'clone',
  'publish',
  'unpublish',
  'deprecate',
  'login',
  'logout',
  'adduser',
  'token',
  'owner',
  'access',
  'dist-tag',
  'yank',
  'nuget',
  'install',
  'i',
  'ci',
  'add',
  'remove',
  'uninstall',
  'update',
  'upgrade',
  'link',
  'exec',
  'x',
  'get',
  'pip',
  // npm spellings of install, and commands that fetch and run new code or change dependencies.
  'in',
  'ins',
  'inst',
  'insta',
  'instal',
  'isntall',
  'it',
  'cit',
  'install-test',
  'install-ci-test',
  'init',
  'create',
  'rebuild',
  'explore',
  'dedupe',
  'dlx',
  'global',
  'plugin',
  'self-update',
  // Git settings given on the command line can name a program that Git then runs (for example core.fsmonitor),
  // and these options point Git at another repository.
  '-c',
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--work-tree'
]);
// Words that change settings, certificates or programs of the whole computer, and mean something harmless elsewhere (python -W error).
const wholeComputer: Record<string, RegExp> = {
  go: /^--?[wu](=|$)/,
  dotnet: /^(dev-certs|workload|tool|sdk|user-secrets)$/i,
  pnpm: /^(setup|env|approve-builds)$/,
  yarn: /^set$/,
  bun: /^pm$/
};
// For these two, the first word must be one of a known few. Git runs aliases from the user's settings (git co is often checkout), and npm
// accepts shortened names (npm publ), so any other word can mean something else than it says.
const plainSubcommands: Record<string, string[]> = {
  git: [
    'status',
    'diff',
    'log',
    'show',
    'blame',
    'grep',
    'shortlog',
    'describe',
    'ls-files',
    'ls-tree',
    'rev-parse',
    'rev-list',
    'merge-base',
    'name-rev',
    'cat-file',
    'diff-tree',
    'diff-index',
    'diff-files',
    'for-each-ref',
    'show-ref',
    'check-ignore',
    'check-attr',
    'count-objects',
    'commit',
    'mv',
    'tag',
    'version',
    '--version'
  ],
  npm: [
    'test',
    't',
    'tst',
    'run',
    'run-script',
    'start',
    'stop',
    'restart',
    'ls',
    'list',
    'll',
    'la',
    'outdated',
    'view',
    'info',
    'show',
    'v',
    'why',
    'explain',
    'audit',
    'fund',
    'search',
    'query',
    'root',
    'prefix',
    'pack',
    'version',
    '--version',
    '-v'
  ]
};
const harmlessFirst = new Set(['--no-pager', '--silent', '-s']);
function unknownSubcommand({ executable, args }: Command): string | null {
  const known = plainSubcommands[executable];
  const first = args.find(arg => !harmlessFirst.has(arg));
  return !known || first === undefined || known.includes(first) ? null : first;
}
// Options that run code written in the command itself (node -e "…"), load extra code before the program starts, or start another program.
// Such a command can do anything, so no list of words could make it safe to run unread.
const inlineCode: Record<string, RegExp> = {
  // Node reads _ and - in the name of an option as the same character.
  node: /^(-e|-p|-pe|-r|-i|--(eval|print|require|import|interactive|loader|experimental[-_]loader|inspect([-_](brk|wait|port))?))(=|$)/i,
  bun: /^(-[epri]|--(eval|print|preload|install|inspect(-brk|-wait)?))(=|$)/i,
  deno: /^(eval|repl|--(preload|import|inspect(-brk|-wait)?)(=.*)?)$/i,
  // Several letters can share one dash, and the code may follow without a space: python -Bc"…".
  // These modules do the same: python -m timeit "…".
  python: /^(-[bBdEhIOPqsSuvVx?]*([ci]|m(timeit|pdb|code)$)|(timeit|pdb|code)$)/,
  pytest: /^-[qsvxl]*p/,
  go: /^--?(exec|toolexec|vettool)(=|$)/,
  cargo: /^--config(=|$)/,
  // The last one writes into any file that the command names. Git accepts a shortened name as well.
  git: /^(-O|--open|--out(?!put-))/
};
const runsInlineCode = (executable: string, arg: string) => inlineCode[executable]?.test(arg) ?? false;
// Paths in arguments that leave the project (and the added folders that allow changes): absolute paths elsewhere,
// paths that climb out with .., and ~ for the home folder. The value of --option=value is checked as well.
type ReviewedCommand = Command & Pick<Partial<CommandPayload>, 'repo' | 'roots'>;
function outsidePath(command: ReviewedCommand): string | null {
  const roots = [command.repo, ...(Array.isArray(command.roots) ? command.roots : [])].filter(isText).filter(Boolean);
  for (const arg of command.args) {
    const text = String(arg);
    const equals = text.indexOf('=');
    // dotnet writes options with a slash on every system: /p:Name=value. One with another slash can hold a path and is checked as usual.
    if (command.executable === 'dotnet' && /^\/[a-z]+:[^\\/]*$/i.test(text)) continue;
    const outside = (text.startsWith('-') && equals > 0 ? [text, text.slice(equals + 1)] : [text]).find(value => leaves(roots, value));
    if (outside !== undefined) return outside;
  }
  return null;
}
// On Windows a single leading slash is usually an option (dotnet /p:Name=value), unless a whole folder name follows (/Users/me).
const rootSlash = process.platform === 'win32' ? /^[\\/][^\\/:=]+[\\/]/ : /^\//;
function leaves(roots: string[], value: string): boolean {
  const home = /^~([\\/]|$)/.test(value);
  const absolute = home || /^([A-Za-z]:|[\\/]{2})/.test(value) || rootSlash.test(value);
  if (!absolute && !value.split(/[\\/]/).includes('..')) return false;
  if (!roots.length) return true;
  const target = home ? path.join(os.homedir(), value.slice(1)) : path.resolve(roots[0], value);
  return !roots.some(root => isInside(root, target));
}
// Why a command must be read by a person even in "Auto-accept all" mode, or null. This reduces risk but cannot make
// auto-run safe: `node script.js` or `npm test` can still execute whatever code the model has just written.
export function commandReviewReason(command: ReviewedCommand): string | null {
  if (!command || !Array.isArray(command.args)) return 'The command is incomplete.';
  if (reviewedExecutables.has(command.executable)) return `${command.executable} can download or run any code, so it is always reviewed.`;
  if (!executables.includes(command.executable)) {
    return `${command.executable} is not one of the usual development programs, so you decide whether it may run.`;
  }
  // Secrets never leave the computer: a command that names a secret file, or carries a value that looks like a key, is read first.
  const secretFile = command.args.find(secretPathArg);
  if (secretFile !== undefined) {
    return `"${secretFile}" names a file that holds secrets (.env, keys, credentials), so the command is always reviewed.`;
  }
  if (command.args.some(looksSecret)) {
    return 'An argument looks like a password, key, or access token, so the command is always reviewed. Secrets must never be sent anywhere.';
  }
  const inline = command.args.find(arg => runsInlineCode(command.executable, arg));
  if (inline !== undefined) return `${inline} can run code that is written in the command or loaded by it, so it is always reviewed.`;
  const risky = command.args.find(arg => {
    const text = String(arg).toLowerCase();
    return (
      alwaysReview.has(text) ||
      wholeComputer[command.executable]?.test(arg) ||
      text.startsWith('--config-env=') ||
      text.startsWith('--exec-path=') ||
      text.startsWith('--git-dir=') ||
      text.startsWith('--work-tree=')
    );
  });
  if (risky !== undefined) return `"${risky}" can change your repository, dependencies, or settings, so it is always reviewed.`;
  if (isInstall(command)) return 'The command installs packages, which can bring new code into the project, so it is always reviewed.';
  const unknown = unknownSubcommand(command);
  if (unknown !== null) {
    return `"${unknown}" is not one of the ${command.executable} commands known to be harmless. It can be a shortcut for something else, so it is always reviewed.`;
  }
  // Usually code from the internet: deno run https://… or npm:…, bun x with a URL, go run example.com/tool@latest.
  const web = command.args.find(
    arg =>
      /^(https?|file|npm|jsr|ssh|git|git\+[a-z]+|github|gitlab|bitbucket):/i.test(arg) ||
      (command.executable === 'go' && /@(latest|upgrade|patch|v\d)/.test(arg))
  );
  if (web !== undefined) return `"${web}" is a web address, a file URL, or a package from the internet, so the command is always reviewed.`;
  const outside = outsidePath(command);
  if (outside) {
    return `${outside} is outside the project${Array.isArray(command.roots) && command.roots.length ? ' and the folders that allow changes' : ''}, so the command is always reviewed.`;
  }
  return null;
}
export function needsManualReview(command: ReviewedCommand): boolean {
  return commandReviewReason(command) !== null;
}

// Files that decide what commands and tools do: package scripts, build and test configuration, Git hooks, CI, editor tasks,
// shell scripts, and agent instructions. A change to one could make the next approved-looking command (npm test) run
// something else, so these are always reviewed, also in the auto-accept modes.
const sensitiveFolders = new Set([
  '.github',
  '.husky',
  '.githooks',
  '.vscode',
  '.devcontainer',
  '.circleci',
  '.gitlab',
  '.idea',
  '.claude',
  '.cargo'
]);
const sensitiveNames = new Set([
  'package.json',
  'makefile',
  'gnumakefile',
  'justfile',
  'taskfile.yml',
  'taskfile.yaml',
  'setup.py',
  'setup.cfg',
  'pyproject.toml',
  'conftest.py',
  'noxfile.py',
  'tox.ini',
  'pytest.ini',
  'cargo.toml',
  'build.rs',
  'directory.build.props',
  'directory.build.targets',
  'global.json',
  'nuget.config',
  'agents.md',
  'claude.md',
  'hosts',
  'lmhosts',
  '.gitattributes',
  '.gitmodules',
  '.pre-commit-config.yaml',
  'lefthook.yml',
  'lefthook.yaml',
  'deno.json',
  'deno.jsonc',
  'bunfig.toml',
  '.yarnrc.yml',
  '.yarnrc',
  '.pnpmfile.cjs',
  '.gitlab-ci.yml'
]);
const sensitiveExtensions = /\.(ps1|psm1|psd1|bat|cmd|sh|bash|zsh|fish|csproj|fsproj|vbproj|props|targets)$/i;
export function sensitiveFile(relative: unknown): boolean {
  if (typeof relative !== 'string' || !relative) return false;
  const parts = relative
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean);
  const name = parts.at(-1) ?? '';
  return parts.slice(0, -1).some(part => sensitiveFolders.has(part)) || sensitiveNames.has(name) || sensitiveExtensions.test(name);
}
function fileReviewReason(payload: Partial<FilePayload> | undefined): string | null {
  const file = [payload?.path, payload?.renameTo].find(sensitiveFile);
  if (file) return `${file} can change what commands, tests, or tools run, so changes to it are always reviewed.`;
  // A credential written into a file is one commit away from being published. Only new ones count, not those already there.
  if (mentionsHostsFile(payload?.after) && !mentionsHostsFile(payload?.before)) {
    return 'The new text refers to the system hosts file. Code that touches it always needs your decision.';
  }
  // Invisible characters can hide instructions, or make code look different from what it does (Trojan Source).
  const hiddenAfter = hiddenText(payload?.after);
  const hiddenBefore = hiddenText(payload?.before);
  if (hiddenAfter && hiddenAfter.total > (hiddenBefore?.total || 0)) {
    return `The new text adds hidden characters that people cannot see (${Object.keys(hiddenAfter.counts).join(', ')}), on line${hiddenAfter.lines.length === 1 ? '' : 's'} ${hiddenAfter.lines.join(', ')}. They can make code look different from what it does.`;
  }
  if (mentionsPasswordVault(payload?.after) && !mentionsPasswordVault(payload?.before)) {
    return 'The new text refers to a password database (KeePass .kdbx, .kdb, or .keyx). Code that touches one always needs your decision.';
  }
  if (looksSecret(payload?.after) && !looksSecret(payload?.before)) {
    return 'The new text contains something that looks like a password, key, or access token. Use a placeholder or an environment variable instead.';
  }
  return null;
}
type Proposal = { [K in Action['kind']]: { kind: K; payload: Extract<Action, { kind: K }>['payload'] } }[Action['kind']];
export function reviewReason(action: Proposal): string | null {
  if (action.kind === 'file') return fileReviewReason(action.payload);
  if (action.kind === 'command') return commandReviewReason(action.payload);
  if (action.kind === 'mcp') return serverReviewReason(action.payload);
  return null;
}
// Commands the user allowed for a project must match exactly: the same executable and the same arguments.
type Rules = Record<string, Command[]>;
const sameCommand = (a: Command, b: Command) =>
  a?.executable === b?.executable &&
  Array.isArray(a?.args) &&
  Array.isArray(b?.args) &&
  a.args.length === b.args.length &&
  a.args.every((arg, index) => arg === b.args[index]);
export function isAllowlisted(rules: Rules | undefined, command: ReviewedCommand): boolean {
  const list = rules && command?.repo && Object.hasOwn(rules, command.repo) ? rules[command.repo] : null;
  return Array.isArray(list) && !needsManualReview(command) && list.some(rule => sameCommand(rule, command));
}
export function addRule(rules: Rules | undefined, repo: string, command: Command): Rules {
  const current = rules && Object.hasOwn(rules, repo) && Array.isArray(rules[repo]) ? rules[repo] : [];
  if (current.some(rule => sameCommand(rule, command))) return rules || {};
  if (current.length >= 50) throw new Error('A project can have at most 50 allowed commands. Remove one in Settings first.');
  return { ...rules, [repo]: [...current, { executable: command.executable, args: [...command.args] }] };
}
export function removeRule(rules: Rules | undefined, repo: string, command: Command): Rules {
  if (!rules || !Object.hasOwn(rules, repo) || !Array.isArray(rules[repo])) return rules || {};
  const rest = rules[repo].filter(rule => !sameCommand(rule, command));
  const next = { ...rules, [repo]: rest };
  if (!rest.length) delete next[repo];
  return next;
}
export function autoApproves(level: ApprovalMode, action: Proposal, rules?: Rules): boolean {
  // Careful mode: after the model read untrusted content in this turn, nothing runs or is saved without a person, not even
  // commands the user always allowed.
  if ('careful' in action.payload && action.payload.careful) return false;
  if (action.kind === 'file') return (level === 'edits' || level === 'all') && !fileReviewReason(action.payload);
  if (action.kind === 'command') return isAllowlisted(rules, action.payload) || (level === 'all' && !needsManualReview(action.payload));
  // What such a tool does is only known to its server, so no mode lets it run. Only the user's own choice for this one tool does.
  if (action.kind === 'mcp') return action.payload.allowed === true && !serverReviewReason(action.payload);
  return false;
}

// The change that undoes an applied file proposal. The stale-file check in apply() then protects later edits.
export function reverseProposal(payload: FilePayload): FilePayload {
  if (payload.directory) {
    return {
      repo: payload.repo,
      path: payload.path,
      directory: payload.directory === 'create' ? 'remove' : 'create',
      before: null,
      after: null
    };
  }
  if (payload.renameTo) {
    return { repo: payload.repo, path: payload.renameTo, renameTo: payload.path, before: payload.after, after: payload.before };
  }
  return { repo: payload.repo, path: payload.path, before: payload.after, after: payload.before };
}
