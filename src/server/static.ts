// The files of the page. They are written in TypeScript and there is no build step, so the types are removed when a file is asked for.
import { readdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { appFolder, packaged } from '../project/runtime.ts';

const pageFolder = path.join(appFolder, 'public');
const contentTypes: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.ts': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};
// A closed list made when the app starts: an address either is one of these files or does not exist. Nothing from a request becomes a path.
const list = (folder: string, prefix = '') =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(name => contentTypes[path.extname(name)])
    .map((name): [string, string] => [`${prefix}/${name.split(path.sep).join('/')}`, path.join(folder, name)]);

interface StaticFile {
  type: string;
  data: Uint8Array;
}
const cache = new Map<string, { changed: number; file: StaticFile }>();

// `extra` adds folders under their own address. Only the demo has one: the page that shows every part of the interface.
export function staticFiles(extra: Record<string, string> = {}): (route: string) => Promise<StaticFile | null> {
  const files = new Map([...list(pageFolder), ...Object.entries(extra).flatMap(([prefix, folder]) => list(folder, prefix))]);
  // An update replaces the files of an app that may still be running. It keeps the page that it was started with.
  const kept = packaged ? new Map([...files.values()].map(filename => [filename, read(filename)])) : null;
  return async route => {
    const filename = files.get(route.endsWith('/') ? `${route}index.html` : route);
    return filename ? (kept?.get(filename) ?? read(filename)) : null;
  };
}
async function read(filename: string): Promise<StaticFile> {
  const handle = await open(filename);
  try {
    const { mtimeMs: changed } = await handle.stat();
    const cached = cache.get(filename);
    if (cached?.changed === changed) return cached.file;
    const data = await handle.readFile();
    const extension = path.extname(filename);
    const file = {
      type: `${contentTypes[extension]}; charset=utf-8`,
      data: extension === '.ts' ? Buffer.from(stripTypeScriptTypes(data.toString('utf8'))) : data
    };
    cache.set(filename, { changed, file });
    return file;
  } finally {
    await handle.close();
  }
}
