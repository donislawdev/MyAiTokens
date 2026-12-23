// Paths as text, for a page that does not know which system the server runs on.
export const baseName = (folder: string) => folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder;

// The parts of a path, each with the path that leads to it: C:\ > Users > me, or / > home > me.
export function pathParts(full: string): { name: string; path: string }[] {
  const windows = /^[A-Za-z]:|^\\\\/.test(full), separator = windows ? '\\' : '/';
  const parts: { name: string; path: string }[] = [];
  let walked = full.startsWith('\\\\') ? '\\\\' : full.startsWith('/') ? '/' : '';
  if (walked === '/') parts.push({ name: '/', path: '/' });
  // On Linux and macOS a backslash is an ordinary character of a name.
  for (const part of full.split(windows ? /[\\/]+/ : /\/+/).filter(Boolean)) {
    walked = /^[A-Za-z]:$/.test(part) && !walked ? `${part}\\` : walked.endsWith(separator) ? walked + part : walked + separator + part;
    parts.push({ name: part, path: walked });
  }
  return parts;
}
