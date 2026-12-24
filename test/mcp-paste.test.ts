// The form that adds an MCP server: a command line and back, and everything that pages tell people to paste.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCommandLine, writeCommandLine } from '../public/logic/command-line.ts';
import { nameFrom, nameRule, readPasted, secretIn, unfinished, type PastedServer } from '../public/logic/server-paste.ts';
import { fuzz, type Random } from './support/random.ts';

const one = (text: string): PastedServer => {
  const read = readPasted(text);
  assert.ok(Array.isArray(read), `${JSON.stringify(read)} for ${text}`);
  assert.equal(read.length, 1);
  return read[0];
};

test('a command line is read the way people write it', () => {
  const cases: [string, string[] | null][] = [
    ['npx -y  some-server ', ['npx', '-y', 'some-server']],
    [
      String.raw`"C:\Program Files\My App\app.exe" --dir C:\Users\me\ -v`,
      [String.raw`C:\Program Files\My App\app.exe`, '--dir', 'C:\\Users\\me\\', '-v']
    ],
    [String.raw`run "C:\My Files\\" next`, ['run', 'C:\\My Files\\', 'next']],
    [String.raw`run --json "{\"a\": \"b c\"}"`, ['run', '--json', '{"a": "b c"}']],
    [`run '{"a": 1}' it's`, ['run', '{"a": 1}', "it's"]],
    ['run "" --name="two words"', ['run', '', '--name=two words']],
    ['npx \\\n  -y `\r\n  server ^\n  --flag', ['npx', '-y', 'server', '--flag']],
    ['', []],
    ['run "never closed', null],
    ["run 'never closed", null]
  ];
  for (const [text, words] of cases) assert.deepEqual(readCommandLine(text), words, text);
});

const some = (random: Random, parts: string[], most: number) =>
  Array.from({ length: random.between(0, most) }, () => random.pick(parts)).join('');
const letters = ['a', ' ', '"', "'", '\\', '`', '^', '\n', '\r\n', '-', '$', 'ż', '👍', '{'];
test('fuzz: every command comes back as it was written, and no text breaks the reader', async () => {
  await fuzz(random => {
    const words = Array.from({ length: random.between(1, 5) }, () => some(random, letters, 12));
    assert.deepEqual(readCommandLine(writeCommandLine(words)), words);
    const read = readCommandLine(some(random, letters, 30));
    assert.ok(read === null || read.every(item => typeof item === 'string'));
  }, 4000);
});

test('the ways to add a server to other apps are understood', () => {
  const files: PastedServer = { name: 'files', words: ['npx', '-y', '@scope/server-files', 'C:\\My Files'], values: { TOKEN: 'abc' } };
  const entry = { command: 'npx', args: ['-y', '@scope/server-files', 'C:\\My Files'], env: { TOKEN: 'abc' } };
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  const pasted: Record<string, string> = {
    'Claude Desktop': json({ mcpServers: { files: entry } }),
    'without the outer braces': `"files": ${json(entry)}`,
    'with comments and a last comma': `{\n  // The files\n  "mcpServers": { "files": ${json(entry).replace(/\}$/, ',}')}, /* end */ }\n}`,
    'VS Code': json({ inputs: [{ id: 'x', type: 'promptString' }], servers: { files: { type: 'stdio', ...entry, tools: ['*'] } } }),
    'VS Code settings': json({ 'editor.fontSize': 12, mcp: { servers: { files: entry } } }),
    opencode: json({ mcp: { files: { type: 'local', command: ['npx', ...entry.args], environment: entry.env } } }),
    'only the server': json({ name: 'files', ...entry }),
    'with cmd for Windows': json({ mcpServers: { files: { ...entry, command: 'cmd', args: ['/c', 'npx', ...entry.args] } } }),
    Codex: `# The files\n[mcp_servers.files]\ncommand = "npx"\nargs = [\n  "-y", # yes\n  "@scope/server-files",\n  'C:\\My Files',\n]\n\n[mcp_servers.files.env]\nTOKEN = "abc"\n\n[other]\ncommand = "x"`,
    'Codex on fewer lines': `[mcp_servers."files"]\r\ncommand = 'npx'\r\nargs = ["-y", "@scope/server-files", "C:\\\\My Files"]\r\nenv = { TOKEN = "abc" }\r\n`,
    'Claude Code': `claude mcp add --transport stdio --scope user files --env TOKEN=abc -- npx -y @scope/server-files "C:\\My Files"`,
    'Claude Code in PowerShell': `claude mcp add -s user -e TOKEN=abc -- files "--" npx -y @scope/server-files 'C:\\My Files'`.replace(
      '-- files',
      'files'
    ),
    'Gemini CLI': `gemini mcp add -e TOKEN=abc files npx -y @scope/server-files "C:\\My Files"`,
    'JSON in a line': `claude mcp add-json files '${JSON.stringify(entry)}'`,
    'JSON with its name': `code --add-mcp '${JSON.stringify({ name: 'files', ...entry })}'`,
    'a command': `TOKEN=abc npx -y @scope/server-files "C:\\My Files"`,
    'a command with its prompt': `$ TOKEN=abc npx \\\n  -y @scope/server-files \\\n  "C:\\My Files"`
  };
  for (const [name, text] of Object.entries(pasted)) assert.deepEqual(one(text), files, name);
  const two = readPasted(
    json({ mcpServers: { a: entry, 'my.server (beta)': { command: 'uvx run-this' }, web: { url: 'https://example.com' } } })
  );
  assert.ok(Array.isArray(two));
  assert.deepEqual(
    two.map(({ name, words }) => [name, words[0], words.length]),
    [
      ['a', 'npx', 4],
      ['my-server-beta', 'uvx', 2]
    ]
  );
});

test('what cannot be used is told apart', () => {
  for (const [text, problem] of [
    ['{"mcpServers": {"x": {"url": "https://example.com/mcp"}}}', 'remote'],
    ['claude mcp add --transport http x https://example.com/mcp', 'remote'],
    ['gemini mcp add x https://example.com/mcp', 'remote'],
    ['codex mcp add x --url https://example.com/mcp', 'remote'],
    ['[mcp_servers.x]\nurl = "https://example.com"', 'remote'],
    ['https://example.com/mcp', 'remote'],
    ['npx -y "server', 'quote'],
    ['{"mcpServers": {', 'unknown'],
    ['{"theme": "dark"}', 'unknown'],
    ['claude mcp add x', 'unknown'],
    ['  ', 'unknown'],
    ['x'.repeat(50001), 'unknown']
  ] as const) {
    assert.equal(readPasted(text), problem, text.slice(0, 80));
  }
});

test('a server gets a name, and what is still missing or does not belong into a command is found', () => {
  for (const [line, name] of [
    ['npx -y @modelcontextprotocol/server-filesystem@latest C:/x', 'filesystem'],
    ['uvx mcp-server-git --repository x', 'git'],
    ['uv tool run weather-mcp', 'weather'],
    ['python -m weather_server', 'weather-server'],
    ['node C:\\tools\\Notes.js', 'Notes'],
    ['docker run -i --rm mcp/time', 'time'],
    [String.raw`"C:\Program Files\Files Generator\tfg.exe" mcp`, 'tfg'],
    ['npx -y mcp-server', 'server'],
    ['./123', '']
  ]) {
    assert.equal(nameFrom(readCommandLine(line) ?? []), name, line);
  }
  assert.deepEqual(
    one('{"x": {"command": "a", "env": {"A": "<token>", "B": "YOUR_API_KEY", "C": "${input:key}", "D": 5, "E": "real"}}}').values,
    {
      A: '',
      B: '',
      C: '',
      D: '5',
      E: 'real'
    }
  );
  const words = (line: string) => readCommandLine(line) ?? [];
  assert.equal(unfinished(words('npx server /path/to/files')), '/path/to/files');
  assert.equal(unfinished(words('npx server ${workspaceFolder}')), '${workspaceFolder}');
  assert.equal(unfinished(words('npx server C:/Users/me')), undefined);
  assert.equal(secretIn(words('run --api-key abc')), 'abc');
  assert.equal(secretIn(words('run --token=abc')), '--token=abc');
  // Put together here, so that nobody's scanner takes it for a real one.
  const address = ['postgres://me:pass', 'localhost/x'].join('@');
  assert.equal(secretIn(words(`run ${address}`)), address);
  assert.equal(secretIn(words('run --api-key --verbose C:/keys')), undefined);
});

test('fuzz: whatever is pasted, it becomes fields that the form can show, or a reason', async () => {
  const parts = [
    ...['{', '}', '[', ']', '"', "'", ':', ',', '\n', ' ', '\\', '=', '#', '//', '/*', '*/', '--', '$ ', 'null', '1'],
    ...[
      '"mcpServers"',
      '"command"',
      '"args"',
      '"env"',
      '"npx"',
      '[mcp_servers.x]',
      '[mcp_servers.x.env]',
      'command = "a"',
      'args = ["b"]',
      'env = { A = "b" }'
    ],
    ...['claude mcp add', 'npx', '-e', 'A=b', '--transport', 'http', '"__proto__"', '"url"']
  ];
  let readable = 0;
  await fuzz(random => {
    const text = some(random, parts, 14);
    const read = readPasted(text);
    if (!Array.isArray(read)) return;
    readable++;
    for (const { name, words, values } of read) {
      assert.ok(name === '' || nameRule.test(name), `${name} in ${text}`);
      assert.ok(words.length > 0 && words.every(item => typeof item === 'string'));
      assert.ok(Object.values(values).every(item => typeof item === 'string'));
      assert.deepEqual(readCommandLine(writeCommandLine(words)), words);
    }
  }, 6000);
  assert.ok(readable > 100, `Only ${readable} of the texts were readable.`);
});

test('long and strange text is read in a moment', () => {
  for (const text of [
    '"'.repeat(49000),
    '\\'.repeat(49000),
    '/*'.repeat(24000),
    `{${','.repeat(49000)}`,
    '[mcp_servers.x]\nargs = ['.padEnd(49000, ' ,'),
    "'".repeat(49000)
  ]) {
    const start = performance.now();
    readPasted(text);
    assert.ok(performance.now() - start < 1500, `${Math.round(performance.now() - start)} ms for ${text.slice(0, 20)}`);
  }
});
