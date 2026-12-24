// The MCP server of the tests, as somebody would add it. `words` say how it behaves (see mcp-server.ts).
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('mcp-server.ts', import.meta.url));
export const serverCommand = (words = '') => ({
  executable: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', file, ...words.split(' ').filter(Boolean)]
});
