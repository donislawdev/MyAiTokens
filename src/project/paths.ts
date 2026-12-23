// Which files and folders of a project the app may touch at all. Everything that takes a path goes through these rules.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { oldFolder } from '../data/location.ts';
import { isPrivateFile, systemFolderReason } from '../safety.ts';
import { errorCode, isText } from '../values.ts';

// Dependencies, build output, and the app's own data. Files that hold secrets are listed in safety.ts.
const excluded = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'coverage',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  oldFolder
]);
export function allowedPath(relative: unknown): relative is string {
  return (
    isText(relative) &&
    relative.length > 0 &&
    !relative.includes('\0') &&
    !path.isAbsolute(relative) &&
    !relative.includes(':') &&
    relative
      .split(/[\\/]/)
      .every(
        part =>
          part &&
          part !== '..' &&
          part !== '.' &&
          part === part.trim() &&
          !/[. ]$/.test(part) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
          !excluded.has(part.toLowerCase())
      ) &&
    !isPrivateFile(relative)
  );
}

export async function rootPath(input: unknown): Promise<string> {
  if (!isText(input) || !path.isAbsolute(input)) throw new Error('Enter an absolute local project path.');
  const root = await fs.realpath(input);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('The workspace must be a directory.');
  // A drive root or a system folder would put the hosts file and other system files within reach of the file tools.
  const system = systemFolderReason(root);
  if (system) throw new Error(system);
  return root;
}
// A project folder can be replaced while the app is open (a junction, another drive). Work stops until it is opened again.
export async function verifyRoot(root: string) {
  if (path.relative(root, await rootPath(root)) !== '') {
    throw new Error('The workspace target changed. Open the project again before continuing.');
  }
}
// Pathspecs that keep dependencies and build output out of git ls-files and git grep, even when .gitignore does not list them. They only
// make the output smaller: every path Git returns still goes through allowedPath.
export const excludeSpecs = [...excluded].flatMap(name => [`:(exclude,glob)**/${name}`, `:(exclude,glob)**/${name}/**`]);
export const exists = (filename: string): Promise<boolean> =>
  fs.lstat(filename).then(
    () => true,
    (error: unknown) => {
      if (errorCode(error) === 'ENOENT') return false;
      throw error;
    }
  );
