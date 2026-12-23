// Files of a Code project for the page preview. The same path rules as the model's file tools apply, so secrets, ignored files,
// and links are refused.
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { framed, frameHeaders, previewHeaders, previewTypes } from '../project/preview.ts';
import { Workspace } from '../project/workspace.ts';
import { errorCode, errorMessage } from '../values.ts';
import { fail, sendFile } from './http.ts';
import type { AppState } from './state.ts';

async function locate(workspace: Workspace, name: string) {
  try {
    const filename = await workspace.resolve(name);
    return { filename, info: await stat(filename) };
  } catch (error) {
    throw errorCode(error) === 'ENOENT' ? fail('File not found.', 404) : fail(errorMessage(error), 403);
  }
}

export async function servePreview(state: AppState, request: IncomingMessage, response: ServerResponse) {
  const { pathname, search } = new URL(request.url || '/', 'http://localhost');
  const match = /^\/preview\/([a-f0-9]{64})\/([a-f0-9-]+)\/(.*)$/.exec(pathname);
  if (!match || !state.session.isPreviewToken(match[1])) throw fail('This preview address is not valid. Open the preview again.', 403);
  const session = state.store.conversations.get(match[2]);
  if (session?.mode !== 'code') throw fail('Preview is available for Code conversations.', 404);
  if (request.headers['sec-fetch-dest'] === 'document' && search !== '?picture') {
    return sendFile(response, framed(pathname + search), previewTypes['.html'], frameHeaders);
  }
  let relative: string;
  try {
    relative = decodeURIComponent(match[3]);
  } catch {
    throw fail('Invalid path.');
  }
  if (!relative || relative.endsWith('/')) relative += 'index.html';
  const workspace = new Workspace(session.repo);
  let found = await locate(workspace, relative);
  if (found.info.isDirectory()) found = await locate(workspace, `${relative}/index.html`);
  if (!found.info.isFile() || found.info.size > 20e6) throw fail('This is not a file that can be previewed.', 404);
  const data = await readFile(found.filename);
  const type = previewTypes[path.extname(found.filename).toLowerCase()] || 'application/octet-stream';
  sendFile(response, request.method === 'HEAD' ? '' : data, type, { ...previewHeaders, 'content-length': data.length });
}
