// The MCP servers in Settings: adding one, choosing its tools, and starting it again. Every answer is the whole list, as it is now.
import path from 'node:path';
import { offeredName } from '../../mcp/definitions.ts';
import type { SecretValues } from '../../mcp/programs.ts';
import { asClientTool, mostToolsOn } from '../../mcp/servers.ts';
import type { McpServersView, McpServerView, McpToolView } from '../../page-data.ts';
import { estimateTokens } from '../../providers/estimate.ts';
import type { McpServer, McpTool } from '../../mcp-types.ts';
import type { Command } from '../../types.ts';
import { asObject, isObject, isText, isTextList, type JsonObject } from '../../values.ts';
import { fail, route, type Call, type Route } from '../http.ts';
import type { AppState } from '../state.ts';

function toolView(server: string, tool: McpTool): McpToolView {
  const { schema, fingerprint: _fingerprint, ...rest } = tool;
  return {
    ...rest,
    offered: offeredName(server, tool.name),
    parameters: Object.keys(asObject(schema.properties)),
    tokens: estimateTokens(asClientTool(server, tool))
  };
}
function serverView({ servers }: AppState, { handshake: _handshake, tools, ...server }: McpServer): McpServerView {
  const { state, problem } = servers.state(server.id);
  return { ...server, tools: tools.map(tool => toolView(server.name, tool)), state, ...(problem ? { failure: problem } : {}) };
}
const listed = (state: AppState): McpServersView => ({
  servers: state.servers.list().map(server => serverView(state, server)),
  toolsOn: state.servers.toolsOn(),
  mostToolsOn
});

// The command is the user's own, so it may be any program. Only what could never start is turned down, with words that help.
function readServerCommand({ executable, args }: JsonObject): Command {
  const program = isText(executable) ? executable.trim() : '';
  if (!program || program.length > 1000 || /\p{Cc}/u.test(program)) throw fail('Enter the program that starts the server, such as npx.');
  if (!isTextList(args) || args.length > 100 || args.some(arg => arg.length > 4000 || arg.includes('\0'))) {
    throw fail('A server can get at most 100 arguments of 4,000 characters each.');
  }
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(program)) {
    throw fail(
      `${path.win32.basename(program)} is a script, and Windows cannot start it by itself. Enter the program that the script starts, such as npx or node.`
    );
  }
  // A path that is not whole would depend on the folder in which the server starts.
  if (/[\\/]/.test(program) && !path.isAbsolute(program)) throw fail('Enter the name of a program, such as npx, or its full path.');
  return { executable: program, args: [...args] };
}
// The values in the order in which they were entered. An empty one stands for the value that is already there.
function readServerSecrets(input: unknown): SecretValues {
  if (!isObject(input)) throw fail('Enter each secret value with its name.');
  const entries = Object.entries(input);
  if (entries.length > 50) throw fail('A server can get at most 50 values.');
  for (const [name, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) {
      throw fail(`"${name.slice(0, 100)}" cannot be the name of a value. Use letters, digits and _, such as API_TOKEN.`);
    }
    // They would change how Node or the system starts the program, and not what the server knows.
    if (/^(path|pathext|comspec|systemroot|node_options|ld_\w+|dyld_\w+)$/i.test(name))
      throw fail(`${name} belongs to the system and cannot be set here.`);
    if (!isText(value) || value.length > 10000 || value.includes('\0')) throw fail(`The value of ${name} is too long or not a text.`);
  }
  return Object.fromEntries(entries) as SecretValues;
}
function readName(name: unknown): string {
  if (isText(name) && /^[a-z][a-z0-9-]{0,23}$/i.test(name)) return name;
  throw fail('Give the server a name of at most 24 letters, digits and dashes, starting with a letter.');
}
// Somebody who closes the page or presses Cancel does not wait any more, so the server that is starting is stopped.
function leaving({ response }: Call): AbortSignal {
  const left = new AbortController();
  response.on('close', () => {
    if (!response.writableEnded) left.abort();
  });
  return left.signal;
}

async function add(state: AppState, call: Call) {
  const input = await call.body();
  const secrets = readServerSecrets(input.secrets);
  const empty = Object.keys(secrets).find(name => !secrets[name]);
  if (empty) throw fail(`Enter the value of ${empty}.`);
  const { kept } = await state.servers.add({ name: readName(input.name), command: readServerCommand(input), secrets }, leaving(call));
  return { ...listed(state), kept };
}
async function change(state: AppState, call: Call) {
  const [id] = call.params;
  const input = await call.body();
  const command = readServerCommand(input);
  const entered = readServerSecrets(input.secrets);
  const { kept } = await state.servers.change(id, { command, secrets: await state.secrets.fill(id, entered) }, leaving(call));
  return { ...listed(state), kept };
}
async function remove(state: AppState, { params: [id] }: Call) {
  const forgotten = await state.servers.remove(id);
  return { ...listed(state), forgotten };
}
async function chooseTool(state: AppState, { params: [id], body }: Call) {
  const { names, on, always } = await body();
  const isChoice = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean';
  if (!isTextList(names) || !names.length || !isChoice(on) || !isChoice(always)) throw fail('Choose a tool, and what to do with it.');
  state.servers.choose(id, names, { on, always });
}
async function turn(state: AppState, { params: [id], body }: Call) {
  const { on } = await body();
  if (typeof on !== 'boolean') throw fail('Choose whether the server is on.');
  await state.servers.turn(id, on);
}

export const serverRoutes = (state: AppState): Route[] => {
  const after = (work: (call: Call) => unknown) => async (call: Call) => {
    await work(call);
    return listed(state);
  };
  return [
    route('GET', '/api/servers', () => listed(state)),
    route('POST', '/api/servers', call => add(state, call)),
    route('POST', '/api/servers/:id', call => change(state, call)),
    route(
      'POST',
      '/api/servers/:id/turn',
      after(call => turn(state, call))
    ),
    route(
      'POST',
      '/api/servers/:id/tool',
      after(call => chooseTool(state, call))
    ),
    route(
      'POST',
      '/api/servers/:id/start',
      after(({ params: [id] }) => state.servers.restart(id))
    ),
    route('POST', '/api/servers/:id/remove', call => remove(state, call))
  ];
};
