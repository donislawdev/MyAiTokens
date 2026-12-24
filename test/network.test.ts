// The way out of this computer. The app promises that it talks to the providers whose key was entered, to the programs on this computer that
// were connected, to itself, and to nobody else.
// So every place that can connect, listen, or start another program stands in a list here, and a new one is a decision, not an accident.
//
// What this cannot prove: what another program does after the app has started it (Git, a test, a browser), and what a provider does with a
// request. For those there are the approvals, `offlineEnvironment`, and the provider's own terms.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteral,
  isTemplateLiteralToken,
  isTypeNode,
  type ImportDeclaration,
  type Node
} from 'typescript/ast';
import { code, files, parse, read, visit, type Code } from './support/code.ts';

type Way = 'connects' | 'listens' | 'starts a program';
const modules: Record<string, Way> = {
  'node:child_process': 'starts a program',
  'node:cluster': 'starts a program',
  'node:dgram': 'connects',
  'node:dns': 'connects',
  'node:http': 'listens',
  'node:http2': 'connects',
  'node:https': 'connects',
  'node:inspector': 'listens',
  'node:net': 'connects',
  'node:tls': 'connects',
  'node:worker_threads': 'starts a program'
};
const globals = /^(fetch|EventSource|WebSocket|WebTransport|XMLHttpRequest|RTCPeerConnection|sendBeacon|importScripts)$/;

// Each place with what it does there, and why it may. One more way in the same file is a new entry as well.
const places: Record<string, Partial<Record<Way, string>>> = {
  'src/providers/http.ts': { connects: 'asks a provider, with the key of that provider' },
  'src/providers/local/request.ts': { connects: 'asks a program on this computer that runs models, after the person connected it' },
  'src/server/open-page.ts': {
    connects: 'asks whether the app is running already, at its own address',
    'starts a program': 'opens the page in the browser of the person'
  },
  'src/server/app.ts': { listens: 'answers the page' },
  'src/server/port.ts': { listens: 'looks for a free port' },
  'server.ts': { listens: 'answers the page' },
  'src/project/commands.ts': { 'starts a program': 'runs Git, and the commands that the person allowed' },
  'public/core/api.ts': { connects: 'asks the app' },
  'public/core/dom.ts': { connects: 'reads the icons of the app' },
  'public/actions/tasks.ts': { connects: 'hears from the app how a task goes on' }
};

function waysOf(file: Code): Way[] {
  const found = new Set<Way>();
  visit(file.tree, node => {
    if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier) && node.importClause?.phaseModifier === undefined) {
      const { text } = node.moduleSpecifier;
      const way = modules[(text.startsWith('node:') ? text : `node:${text}`).replace(/^(node:\w+)\/.*/, '$1')];
      if (text === 'http' || text === 'node:http') for (const one of waysOfHttp(node, file.text)) found.add(one);
      else if (way) found.add(way);
    }
    if (isCallExpression(node) && isPropertyAccessExpression(node.expression) && node.expression.name.text === 'listen')
      found.add('listens');
    if (isIdentifier(node) && globals.test(node.text) && isValue(node)) found.add('connects');
  });
  return [...found].sort();
}
// The module of the server can ask as well: with a part of it, under any name, or through the whole module.
const asking = /^(request|get|Agent)$/;
function waysOfHttp({ importClause }: ImportDeclaration, text: string): Way[] {
  const bindings = importClause?.namedBindings;
  if (bindings && isNamedImports(bindings)) {
    return bindings.elements
      .filter(({ isTypeOnly }) => !isTypeOnly)
      .map(({ propertyName, name }) => (asking.test((propertyName ?? name).text) ? 'connects' : 'listens'));
  }
  const whole = (bindings ?? importClause)?.name?.getText() ?? '';
  const used = [...text.matchAll(/([\w$]+)\s*\??\.\s*(\w+)/g)].filter(([, module]) => module === whole).map(([, , part]) => part);
  return used.some(part => asking.test(part)) ? ['connects', 'listens'] : ['listens'];
}
// Not a type, and not the name of a property that is called the same.
function isValue(node: Node): boolean {
  const { parent } = node;
  if (isPropertyAccessExpression(parent) && parent.name === node)
    return /^(window|globalThis|self|navigator)$/.test(parent.expression.getText());
  return !isTypeNode(parent) && (parent as { name?: Node }).name !== node;
}
const program = code.filter(file => /^(src|public)\/|^server\.ts$/.test(file.path));

test('only the places in the list can connect, listen, or start a program', () => {
  assert.ok(program.length > 150);
  const found = Object.fromEntries(program.flatMap(file => (waysOf(file).length ? [[file.path, waysOf(file)]] : [])));
  const allowed = Object.fromEntries(Object.entries(places).map(([file, ways]) => [file, Object.keys(ways).sort()]));
  assert.deepEqual(found, allowed);
  const ways = (text: string) => waysOf(parse('src/a.ts', text)).join();
  for (const [text, expected] of [
    ["fetch('/a');", 'connects'],
    ['const ask = globalThis.fetch;', 'connects'],
    ["new WebSocket('ws://a');", 'connects'],
    ["navigator.sendBeacon('/a');", 'connects'],
    ["import { connect } from 'node:tls';", 'connects'],
    ["import * as dns from 'dns/promises';", 'connects'],
    ["import { request } from 'node:http';", 'connects'],
    ["import { createServer, request } from 'node:http';", 'connects,listens'],
    ["import { get as ask, Agent } from 'http';", 'connects'],
    ["import http from 'node:http'; http.createServer();", 'listens'],
    ["import * as web from 'node:http'; web.request('http://a');", 'connects,listens'],
    ["import { createServer, type Agent } from 'node:http';", 'listens'],
    ["import { execFile } from 'child_process';", 'starts a program'],
    ['server.listen(0);', 'listens'],
    ["import type { Server } from 'node:http';", ''],
    ["const fetchImpl: typeof fetch = git.fetch; const a = { fetch: 1 }; '// fetch()';", '']
  ]) {
    assert.equal(ways(text), expected, text);
  }
});

test('the app can be reached from this computer only', () => {
  const heard = program.flatMap(file => [...file.text.matchAll(/\.listen\(([^)]*)\)/g)].map(([, inside]) => `${file.path} ${inside}`));
  assert.ok(heard.length > 1);
  assert.deepEqual(
    heard.filter(text => !/, '127\.0\.0\.1'(,|$)/.test(text)),
    []
  );
});

// Every address in the program. The first ones are asked, the others are links that the person can open.
const providersOwn = {
  'api.anthropic.com': 'Claude',
  'api.deepseek.com': 'DeepSeek',
  'api.grok.com': 'Grok',
  'api.openai.com': 'OpenAI',
  'generativelanguage.googleapis.com': 'Gemini'
};
const links = {
  'aistudio.google.com': 'keys, prices, and terms of Gemini',
  'api-docs.deepseek.com': 'prices of DeepSeek',
  'cdn.deepseek.com': 'the privacy policy of DeepSeek',
  'console.x.ai': 'keys of Grok',
  'developers.openai.com': 'prices of OpenAI, and what it keeps',
  'docs.grok.com': 'prices of Grok, and what it keeps',
  'platform.claude.com': 'keys and prices of Claude, and what it keeps',
  'platform.deepseek.com': 'keys of DeepSeek',
  'platform.openai.com': 'keys of OpenAI',
  'donislawdev.com': 'how to support the project',
  'github.com': 'the project, and pull requests to review',
  'lmstudio.ai': 'where to get LM Studio, and models for it',
  'nodejs.org': 'where to get Node.js',
  'ollama.com': 'where to get Ollama, and models for it',
  'www.w3.org': 'the name of the picture format, which nobody opens'
};
// This computer, and names that only exist while the program runs.
const own = /^(127\.0\.0\.1|localhost|\$\{.*)$/;
const hostsIn = (text: string) => [...text.matchAll(/\b(?:https?|wss?):\/\/([\w.-]+|\$\{)/g)].map(([, host]) => host);
function hostsOf(file: Code): string[] {
  const found: string[] = [];
  visit(file.tree, node => {
    if (isStringLiteral(node) || isTemplateLiteralToken(node)) found.push(...hostsIn(node.text));
  });
  return found.filter(host => !own.test(host));
}
test('the program knows only the addresses in the list, and only a provider names the one it asks', () => {
  const pictures = files.filter(file => /^public\/.*\.(html|css|svg)$/.test(file)).flatMap(file => hostsIn(read(file)));
  const known = new Set([...program.flatMap(hostsOf), ...pictures]);
  assert.deepEqual([...known].sort(), [...Object.keys(providersOwn), ...Object.keys(links)].sort());
  const asked = (file: Code) => hostsOf(file).filter(host => Object.hasOwn(providersOwn, host));
  assert.deepEqual(
    program.filter(file => asked(file).length && !file.path.startsWith('src/providers/')).map(file => file.path),
    []
  );
  // Each API has one file that names it.
  assert.equal(program.flatMap(asked).length, Object.keys(providersOwn).length);
  assert.deepEqual(hostsOf(parse('src/a.ts', "a('https://evil.example/x'); b(`wss://${c}.example`, 'http://127.0.0.1:1');")), [
    'evil.example'
  ]);
});

test('nothing from somebody else runs inside the app', () => {
  const { dependencies, optionalDependencies, peerDependencies, bundleDependencies } = JSON.parse(read('package.json'));
  assert.deepEqual([dependencies, optionalDependencies, peerDependencies, bundleDependencies], Array(4).fill(undefined));
});
