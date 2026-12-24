// The local server: checks who is asking, then hands the request to the page files, the preview, or a route.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TakeScreenshot } from '../agent/turn-context.ts';
import type { KeySafe } from './key-safe.ts';
import { dataFolder } from '../data/location.ts';
import { previewUrl } from '../project/preview.ts';
import { takeScreenshot } from '../project/screenshot.ts';
import type { ProviderClient } from '../providers/contract.ts';
import { onlineProviders, providers } from '../providers/registry.ts';
import type { Device } from '../types.ts';
import { errorMessage, errorStatus } from '../values.ts';
import { isAnotherUser } from './asking-user.ts';
import { Connections } from './connection.ts';
import { dispatch, fail, sendFile, sendJson } from './http.ts';
import { setSecurityHeaders } from './local-session.ts';
import { servePreview } from './preview.ts';
import { conversationRoutes } from './routes/conversations.ts';
import { projectRoutes } from './routes/project.ts';
import { serverRoutes } from './routes/servers.ts';
import { settingsRoutes } from './routes/settings.ts';
import { taskRoutes } from './routes/tasks.ts';
import { SavedKeys } from './saved-keys.ts';
import { AppState } from './state.ts';
import { appFolder } from '../project/runtime.ts';
import { staticFiles } from './static.ts';

// Tests and the demo pass simulated providers (by their id), keys, and their own folder. The real app uses the defaults.
// `safe` is where keys can be saved, given the folder of the data. Without it they are only in memory.
export interface AppOptions {
  dataDir?: string;
  environment?: Record<string, string | undefined>;
  clients?: Record<string, ProviderClient>;
  screenshot?: TakeScreenshot;
  safe?: (folder: string) => KeySafe;
  extraPages?: Record<string, string>;
  // On a phone every other app can reach this server as well, and nothing tells them apart. So the page gets its cookie from the app around
  // it, which has it from `cookie`, and nobody gets one by asking.
  device?: Device;
}

export function createApp(options: AppOptions = {}) {
  const dataDir = options.dataDir || dataFolder(appFolder);
  const device = options.device ?? 'computer';
  const connections = new Connections(options.environment ?? process.env, {
    clients: options.clients,
    saved: new SavedKeys(options.safe?.(dataDir) ?? null),
    offered: device === 'phone' ? onlineProviders : providers
  });
  const screenshot: TakeScreenshot =
    options.screenshot ||
    (({ session, path: file, ...rest }) =>
      takeScreenshot({ url: previewUrl(port(), state.session.previewToken, session.id, file), ...rest }));
  const state = new AppState({ dataDir, connections, screenshot, device });
  const { store, runs, processes, servers, session } = state;
  const streams = new Set<http.ServerResponse>();
  const staticFile = staticFiles(options.extraPages);
  const routes = [
    ...taskRoutes(state, streams),
    ...conversationRoutes(state),
    ...settingsRoutes(state),
    ...(device === 'phone' ? [] : [...projectRoutes(state), ...serverRoutes(state)])
  ];
  const batchTimer = setInterval(() => state.pollBatches().catch(() => {}), 120000);
  batchTimer.unref();

  async function handle(request: http.IncomingMessage, response: http.ServerResponse) {
    session.checkHost(request, port());
    // A previewed page is loaded by a sandboxed frame (or a headless browser) without cookies, so it is checked by the secret in its address.
    const reading = request.method === 'GET' || request.method === 'HEAD';
    if (reading && request.url?.startsWith('/preview/')) return servePreview(state, request, response);
    session.checkOrigin(request, port());
    const url = new URL(request.url || '/', `http://${request.headers.host}`);
    const file = request.method === 'GET' ? await staticFile(url.pathname) : null;
    if (file) return sendFile(response, file.data, file.type);
    if (request.method === 'GET' && url.pathname === '/api/bootstrap') {
      // From here on, the cookie says who may use the app.
      if (device === 'phone') session.checkCookie(request, port());
      else if (await isAnotherUser(request))
        throw fail('My AI Tokens was started by another user of this computer. Start your own copy.', 403);
      session.start(response, port());
      return sendJson(response, { ...state.summary(), csrf: session.csrf });
    }
    session.checkCookie(request, port());
    if (!(await dispatch(routes, request, response, url))) throw fail('Not found.', 404);
  }
  const server = http.createServer(async (request, response) => {
    setSecurityHeaders(response);
    try {
      await handle(request, response);
    } catch (error) {
      if (response.headersSent) response.end();
      else sendJson(response, { error: errorMessage(error) || 'Unexpected server error.' }, errorStatus(error) || 400);
    }
  });
  const port = () => (server.address() as AddressInfo | null)?.port ?? 0;
  server.requestTimeout = 0;
  server.headersTimeout = 10000;

  // Stops every running task and closes the event streams, which would otherwise keep the server from shutting down.
  // The returned promise settles once the stopped tasks have saved what they had (at most about three seconds).
  const stop = async () => {
    clearInterval(batchTimer);
    processes.stopAll();
    runs.stopAll('Application is shutting down.');
    const serversStopped = servers.stopAll();
    for (const stream of streams) stream.end();
    for (let waited = 0; runs.size && waited < 3000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
    await serversStopped;
  };
  // The end of the app: `stop`, and nothing is open any more.
  const end = async () => {
    await stop();
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    store.close();
  };
  return {
    server,
    store,
    runs,
    processes,
    mcpServers: servers,
    stop,
    end,
    cookie: () => session.cookie(port()),
    openSavedKeys: () => connections.openSaved(),
    loadModels: () => connections.load(),
    pollBatches: (minimumMs = 0) => state.pollBatches(minimumMs)
  };
}
