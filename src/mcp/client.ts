// The protocol of MCP servers, as far as this app uses it: getting to know the server, its list of tools, and calling one of them.
// There are two kinds of servers. Since the version of 2026-07-28 every request says by itself which version it follows. The older ones begin
// with a handshake (`initialize`). See https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning (read 2026-12-24).
import { asObject, asObjects, asText, isText, isTextList, type JsonObject } from '../values.ts';
import { ServerError, type ServerConnection } from './connection.ts';

const newest = '2026-07-28';
const older = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// The errors by which a server of the newer kind says that it did not like the request. Any other one means an older server.
const newerKind = (error: unknown) => error instanceof ServerError && error.code <= -32020 && error.code >= -32022;
// An older server may leave a question it does not know without an answer. After this long it is greeted in the older way as well.
const silence = 3000;
const mostTools = 200;
const mostPages = 50;

export interface About {
  name: string;
  version: string;
}
interface OpenOptions {
  // Starts the program. It is started again when it did not survive the first question.
  start: () => ServerConnection;
  about: About;
  // What is known from the last time, so that nothing has to be tried.
  handshake?: boolean;
  timeout: number;
  signal?: AbortSignal;
}
interface CallOptions {
  timeout: number;
  signal?: AbortSignal;
}

const pause = (ms: number) =>
  new Promise<'silence'>(resolve => {
    setTimeout(() => resolve('silence'), ms).unref();
  });
function unknownVersion(versions: unknown): Error {
  const list = isTextList(versions) && versions.length ? versions.join(', ').slice(0, 200) : 'an unknown version';
  return new Error(`The server speaks a version of the protocol that this app does not know: ${list}.`);
}

export class McpClient {
  readonly connection: ServerConnection;
  // Whether this server needs the handshake, which is worth remembering.
  readonly handshake: boolean;
  private readonly about: About;
  private constructor(connection: ServerConnection, about: About, handshake: boolean) {
    this.connection = connection;
    this.about = about;
    this.handshake = handshake;
  }

  static async open(options: OpenOptions): Promise<McpClient> {
    const { handshake = false, signal } = options;
    const first = await attempt(options, handshake);
    if (first.met) return new McpClient(first.connection, options.about, first.handshake);
    // Some older servers end when the first thing they hear is not the handshake. And one that needed it may have become a newer one since.
    const again = handshake ? first.error instanceof ServerError : first.died;
    if (!again || signal?.aborted) throw first.error;
    const second = await attempt(options, !handshake);
    if (!second.met) throw second.error;
    return new McpClient(second.connection, options.about, second.handshake);
  }

  private ask(method: string, params: JsonObject, options: CallOptions): Promise<JsonObject> {
    return this.connection.request(method, this.handshake ? params : { ...params, _meta: requestMeta(this.about) }, options);
  }
  // Every tool as the server describes it. `more` says that it has too many to be used.
  async tools(options: CallOptions): Promise<{ tools: JsonObject[]; more: boolean }> {
    const tools: JsonObject[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < mostPages && tools.length <= mostTools; page++) {
      const result = await this.ask('tools/list', cursor === undefined ? {} : { cursor }, options);
      tools.push(...asObjects(result.tools));
      // An empty text is a page like any other. Only a missing one is the end.
      cursor = isText(result.nextCursor) ? result.nextCursor : undefined;
      if (cursor === undefined) return { tools: tools.slice(0, mostTools), more: tools.length > mostTools };
    }
    return { tools: tools.slice(0, mostTools), more: true };
  }
  async call(name: string, input: JsonObject, options: CallOptions): Promise<JsonObject> {
    const result = await this.ask('tools/call', { name, arguments: input }, options);
    const kind = result.resultType ?? 'complete';
    if (kind === 'input_required') throw new Error('The server wants to ask the user something, which this app does not support.');
    if (kind !== 'complete') throw new Error('The server answered in a way that this app does not know.');
    return result;
  }
  close(why?: string) {
    return this.connection.close(why);
  }
}

const requestMeta = (about: About): JsonObject => ({
  'io.modelcontextprotocol/protocolVersion': newest,
  'io.modelcontextprotocol/clientInfo': about,
  'io.modelcontextprotocol/clientCapabilities': {}
});

async function greet(connection: ServerConnection, { about, timeout, signal }: OpenOptions): Promise<void> {
  connection.answersRequests = true;
  const { protocolVersion } = await connection.request(
    'initialize',
    { protocolVersion: older[0], capabilities: {}, clientInfo: about },
    { timeout, signal }
  );
  if (!older.includes(asText(protocolVersion))) throw unknownVersion([protocolVersion]);
  connection.notify('notifications/initialized');
}
type Attempt = { met: true; connection: ServerConnection; handshake: boolean } | { met: false; error: unknown; died: boolean };
// Starts the program and gets to know it. One that did not work out is stopped again.
async function attempt(options: OpenOptions, handshake: boolean): Promise<Attempt> {
  if (options.signal?.aborted) return { met: false, error: new Error('Stopped by the user.'), died: false };
  const connection = options.start();
  try {
    return { met: true, connection, handshake: await meet(connection, options, handshake) };
  } catch (error) {
    const died = !connection.running;
    await connection.close();
    return { met: false, error, died };
  }
}
type Kind = 'newer' | 'older';
// Which kind of server it is, by its answer to a question that only the newer ones know.
async function discover(connection: ServerConnection, { about, timeout, signal }: OpenOptions): Promise<Kind> {
  let versions: unknown;
  try {
    ({ supportedVersions: versions } = await connection.request('server/discover', { _meta: requestMeta(about) }, { timeout, signal }));
  } catch (error) {
    if (!newerKind(error)) {
      if (error instanceof ServerError) return 'older';
      throw error;
    }
    const { supported } = asObject((error as ServerError).data);
    throw supported === undefined ? error : unknownVersion(supported);
  }
  if (isTextList(versions) && versions.includes(newest)) return 'newer';
  if (isTextList(versions) && versions.some(version => older.includes(version))) return 'older';
  throw unknownVersion(versions);
}
// Gets the server ready for requests. Returns whether it needed the handshake.
async function meet(connection: ServerConnection, options: OpenOptions, handshake: boolean): Promise<boolean> {
  if (handshake) {
    await greet(connection, options);
    return true;
  }
  const found = discover(connection, options);
  const early = await Promise.race([found, pause(silence)]);
  if (early === 'newer') return false;
  if (early === 'older') {
    await greet(connection, options);
    return true;
  }
  // It is slow to start, or it does not answer what it does not know. Both greetings are on their way now, and an answer to the handshake decides.
  // A server that turns the handshake down has answered the other question.
  found.catch(() => {});
  try {
    await greet(connection, options);
    return true;
  } catch (error) {
    if (!(error instanceof ServerError)) throw error;
    if ((await found) !== 'newer') throw error;
    connection.answersRequests = false;
    return false;
  }
}
