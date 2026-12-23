// Safer package installs: lifecycle scripts are turned off (install scripts are the most common way malicious npm packages
// run code), and each package name is checked against the project's own dependencies and a list of popular packages, so a
// misspelled or look-alike name (typosquatting) stands out on the approval card. Everything here is local; nothing is looked up.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Command, PackageFinding } from '../types.ts';

const installWords: Record<string, string[]> = {
  npm: [
    'install',
    'i',
    'add',
    'in',
    'ins',
    'inst',
    'insta',
    'instal',
    'isntall',
    'it',
    'ci',
    'cit',
    'install-test',
    'install-ci-test',
    'update',
    'up',
    'upgrade',
    'udpate'
  ],
  pnpm: ['install', 'i', 'add', 'update', 'up', 'upgrade'],
  yarn: ['install', 'add', 'upgrade', 'up'],
  bun: ['install', 'i', 'add', 'update']
};
const isOption = (arg: unknown) => String(arg).startsWith('-');
// Where the word is that makes the command an install, or -1. What follows an option can be its value (`npm --loglevel silent install`) or
// the command itself, and only the program knows which. So behind an option, every word that means an install counts as one.
function installAt({ executable, args }: Command): number {
  const words = installWords[executable] ?? [];
  const first = args.findIndex(arg => !isOption(arg));
  const meant = (arg: string) => words.includes(String(arg).toLowerCase());
  return first > 0 ? args.findIndex((arg, index) => index >= first && meant(arg)) : first === 0 && meant(args[0]) ? 0 : -1;
}
export function isInstall(command: Command): boolean {
  if (!Object.hasOwn(installWords, command?.executable) || !Array.isArray(command.args)) return false;
  // yarn with no subcommand installs too. In `yarn --cwd web`, the only word can be the value of the option.
  const { executable, args } = command;
  const words = args.filter(arg => !isOption(arg)).length;
  return installAt(command) >= 0 || (executable === 'yarn' && (!words || (words === 1 && isOption(args[0]) && args[0] !== '--silent')));
}
export function isPipInstall(command: Command): boolean {
  if (command?.executable !== 'python' || !Array.isArray(command.args)) return false;
  const at = command.args.findIndex((arg, index) => arg === 'pip' && command.args[index - 1] === '-m');
  return at > 0 && command.args.slice(at + 1).find(arg => !String(arg).startsWith('-')) === 'install';
}

// Turns lifecycle scripts off: a flag for npm, pnpm, and bun (shown on the card), and environment variables for yarn,
// whose two major versions take different settings.
export function withoutScripts(command: Command): { args: string[]; env: Record<string, string>; note: string } | null {
  if (!isInstall(command)) return null;
  if (command.executable === 'yarn') {
    return {
      args: command.args,
      env: { YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_SCRIPTS: 'true', npm_config_ignore_scripts: 'true' },
      note: 'Install scripts are turned off for this install (YARN_ENABLE_SCRIPTS=false).'
    };
  }
  // The last word on it wins, so the flag goes behind every other option. What follows -- is no option any more.
  const { args } = command;
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  if (args[end - 1] === '--ignore-scripts') return { args, env: {}, note: '' };
  return {
    args: [...args.slice(0, end), '--ignore-scripts', ...args.slice(end)],
    env: {},
    note: 'Install scripts are turned off for this install (--ignore-scripts). A package with native code may need `npm rebuild <name>` afterwards.'
  };
}

// The package names a command installs, without versions: lodash@4 → lodash, @scope/name@^1 → @scope/name.
interface NamedPackage {
  raw: string;
  name: string;
  source?: boolean;
}
export function packageNames(command: Command): NamedPackage[] {
  let rest: string[];
  if (isInstall(command)) {
    const at = installAt(command);
    rest = at < 0 ? [] : command.args.slice(at + 1);
  } else if (isPipInstall(command)) rest = command.args.slice(command.args.indexOf('install') + 1);
  else return [];
  const names: NamedPackage[] = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = String(rest[index]);
    if (arg.startsWith('-')) {
      // Options with a separate value (pip -r requirements.txt, -e path, --registry url) do not name packages.
      if (
        [
          '-r',
          '--requirement',
          '-c',
          '--constraint',
          '-e',
          '--editable',
          '--registry',
          '-i',
          '--index-url',
          '--extra-index-url',
          '--target',
          '-t',
          '--prefix',
          '--filter',
          '-F',
          '--tag'
        ].includes(arg)
      ) {
        index++;
      }
      continue;
    }
    if (/^(\.|\/|[a-z]:|~|file:|git[+:]|https?:|github:)/i.test(arg) || (arg.includes('/') && !arg.startsWith('@'))) {
      names.push({ raw: arg, name: arg, source: true });
      continue;
    }
    const name = isPipInstall(command) ? arg.split(/[<>=!~;[ ]/)[0] : arg.replace(/^(@?[^@]+)@.*$/, '$1');
    if (name) names.push({ raw: arg, name });
  }
  return names;
}

// The dependencies the project already uses, read from its manifest files.
async function projectDependencies(root: string, python: boolean) {
  const names = new Set<string>();
  const read = async (file: string) => {
    try {
      return await fs.readFile(path.join(root, file), 'utf8');
    } catch {
      return '';
    }
  };
  if (python) {
    for (const line of (await read('requirements.txt')).split(/\r?\n/)) {
      const name = line.trim().split(/[<>=!~;[ #]/)[0];
      if (name && !name.startsWith('-')) names.add(normalizePip(name));
    }
    for (const match of (await read('pyproject.toml')).matchAll(
      /^[ \t]*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*(?:[<>=!~[;,"']|=\s*["{])/gm
    )) {
      names.add(normalizePip(match[1]));
    }
  } else {
    try {
      const manifest = JSON.parse((await read('package.json')) || '{}');
      for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const name of Object.keys(manifest[key] || {})) names.add(name);
      }
    } catch {
      /* A broken package.json lists nothing. */
    }
  }
  return names;
}
const normalizePip = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

// Popular packages, to spot a name that is one or two letters away from one of them.
const popularNpm =
  `react react-dom lodash express axios chalk commander debug typescript eslint prettier webpack vite jest mocha vitest next vue svelte
moment dayjs uuid dotenv cors body-parser jsonwebtoken bcrypt bcryptjs mongoose mysql2 pg sqlite3 better-sqlite3 redis ioredis socket.io ws node-fetch
cross-env rimraf glob minimist yargs inquirer ora semver rxjs zod yup joi ajv tailwindcss postcss autoprefixer sass esbuild rollup nodemon ts-node tsx
concurrently husky lint-staged puppeteer playwright cheerio jquery bootstrap underscore async request colors classnames prop-types styled-components
redux react-redux zustand react-router react-router-dom formik react-hook-form date-fns luxon nanoid immer ramda sharp multer passport helmet morgan
winston pino graphql prisma sequelize typeorm knex mongodb firebase aws-sdk stripe openai electron three d3 chart.js marked highlight.js katex js-yaml
yaml xml2js papaparse qs form-data superagent got ky supertest chai sinon nyc c8 webpack-cli html-webpack-plugin css-loader style-loader babel-loader
ts-loader fs-extra chokidar execa shelljs open tar archiver jszip node-cron cron bull bullmq nodemailer handlebars ejs pug mustache vue-router pinia
@babel/core @babel/preset-env @types/node @types/react @prisma/client @anthropic-ai/sdk @reduxjs/toolkit @emotion/react @angular/core @nestjs/core`.split(
    /\s+/
  );
const popularPip =
  `requests numpy pandas scipy matplotlib seaborn scikit-learn tensorflow torch torchvision keras flask django fastapi uvicorn gunicorn
pydantic sqlalchemy alembic psycopg2 psycopg2-binary pymysql redis celery boto3 botocore pytest pytest-cov black flake8 pylint mypy isort ruff click typer
rich tqdm pyyaml toml jinja2 beautifulsoup4 lxml selenium playwright scrapy pillow opencv-python openai anthropic transformers langchain httpx aiohttp
urllib3 certifi cryptography pyjwt python-dotenv setuptools wheel pip virtualenv poetry pipenv jupyter notebook ipython sympy networkx plotly dash
streamlit gradio openpyxl xlrd python-dateutil pytz arrow pendulum marshmallow attrs six colorama paramiko fabric docker kubernetes`.split(
    /\s+/
  );

// Edit distance with swapped neighbours counted as one change (Damerau-Levenshtein, restricted).
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const rows = Array.from({ length: a.length + 1 }, (_, i): number[] => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}
const squash = (name: string) => name.replace(/[-_.@/]+/g, '');
function lookAlike(name: string, known: string[]): { reason?: string; similarTo?: string } | null {
  if (/[^\x20-\x7e]/.test(name)) return { reason: 'contains letters from other alphabets or invisible characters' };
  for (const other of known) {
    if (other === name) return null;
  }
  const limit = name.length >= 10 ? 2 : name.length >= 5 ? 1 : 0;
  for (const other of known) {
    if (squash(other) === squash(name)) return { similarTo: other };
    if (limit && distance(name, other) <= limit) return { similarTo: other };
  }
  return null;
}

// What the approval card says about each package: already used by the project, new, or suspiciously close to a known name.
export async function packageReport(command: Command, root: string): Promise<PackageFinding[]> {
  const python = isPipInstall(command);
  const names = packageNames(command);
  if (!names.length) return [];
  const used = await projectDependencies(root, python);
  const popular = python ? popularPip : popularNpm;
  return names.slice(0, 20).map(({ raw, name, source }): PackageFinding => {
    if (source) return { name: raw, status: 'source' };
    const key = python ? normalizePip(name) : name.toLowerCase();
    if (used.has(key) || used.has(name)) return { name, status: 'used' };
    const alike = lookAlike(key, [...used, ...popular]);
    if (alike?.reason) return { name, status: 'suspicious', reason: alike.reason };
    if (alike?.similarTo) return { name, status: 'suspicious', similarTo: alike.similarTo };
    return { name, status: popular.includes(key) ? 'popular' : 'new' };
  });
}

// --- Network for commands nobody read ---
// Commands that run without a person reading them first get proxy settings that point nowhere, so npm, pip, git, Node's
// fetch (NODE_USE_ENV_PROXY), Python's requests, curl, Go, and Cargo cannot reach the internet. Local addresses still work.
// This is not a sandbox: a program can ignore these settings.
const nowhere = 'http://127.0.0.1:9';
export const offlineEnvironment = {
  HTTP_PROXY: nowhere,
  HTTPS_PROXY: nowhere,
  ALL_PROXY: nowhere,
  http_proxy: nowhere,
  https_proxy: nowhere,
  all_proxy: nowhere,
  NO_PROXY: 'localhost,127.0.0.1,::1',
  no_proxy: 'localhost,127.0.0.1,::1',
  NODE_USE_ENV_PROXY: '1',
  npm_config_proxy: nowhere,
  npm_config_https_proxy: nowhere,
  npm_config_offline: 'true',
  PIP_NO_INDEX: '1',
  GOPROXY: 'off',
  CARGO_NET_OFFLINE: 'true',
  GIT_ALLOW_PROTOCOL: 'file'
};
