import { execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { parseNodeOutput } from './node-output';

const CLI_LAUNCHER = path.join('codegraph', 'current', 'lib', 'dist', 'bin', 'codegraph.js');
const CLI_BUNDLE = path.join('current', 'lib', 'dist', 'bin', 'codegraph.js');
const CLI_NPM = path.join('node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
const CLI_CANDIDATES = [CLI_LAUNCHER, CLI_BUNDLE, CLI_NPM];
const CLI_BIN_NAMES = ['codegraph', 'codegraph.cmd', 'codegraph.exe'];
const LIMIT_DEFAULT = 12;
const LIMIT_MAX = 40;
const GRAPH_LIMIT = 20;
const TIMEOUT_MS = 20_000;
const LONG_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 8 * 1024 * 1024;
const TEXT_MAX = 200;

const timeoutFor = (long: boolean): number => {
  const override = Number.parseInt(process.env.OPENCHAMBER_CODEGRAPH_TIMEOUT_MS ?? '', 10);
  if (Number.isInteger(override) && override > 0) return override;
  return long ? LONG_TIMEOUT_MS : TIMEOUT_MS;
};

type CliCommand = { nodeBinary: string; cliPath: string };

const trimmed = (value: string | undefined) => (value ?? '').trim();

export const installRoots = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homedir: string): string[] => {
  const custom = trimmed(env.CODEGRAPH_INSTALL_DIR);
  if (platform === 'win32') {
    const appData = trimmed(env.APPDATA);
    const programFiles = trimmed(env.ProgramFiles);
    const localAppData = trimmed(env.LOCALAPPDATA);
    const home = trimmed(homedir);
    return [
      custom,
      localAppData,
      appData ? path.join(appData, 'npm') : '',
      trimmed(env.ProgramData),
      programFiles,
      programFiles ? path.join(programFiles, 'nodejs') : '',
      localAppData ? path.join(localAppData, 'pnpm', 'global') : '',
      home ? path.join(home, '.bun', 'install', 'global', 'node_modules') : '',
    ].filter(Boolean);
  }
  const home = trimmed(homedir);
  return [
    custom,
    home ? path.join(home, '.codegraph') : '',
    home ? path.join(home, '.local', 'share') : '',
    home ? path.join(home, '.local', 'lib') : '',
    home ? path.join(home, '.npm-global', 'lib') : '',
    '/usr/local/lib',
    '/usr/lib',
    '/opt',
    home ? path.join(home, '.bun', 'install', 'global', 'node_modules') : '',
    home ? path.join(home, '.local', 'share', 'pnpm', 'global') : '',
    home ? path.join(home, '.volta', 'tools', 'image', 'packages', '@colbymchenry', 'codegraph', 'lib', 'node_modules') : '',
    platform === 'darwin' ? '/opt/homebrew/lib' : '',
  ].filter(Boolean);
};

const expandPnpmRoots = (roots: string[]): string[] => roots.flatMap((root) => {
  if (path.basename(root) !== 'global' || path.basename(path.dirname(root)) !== 'pnpm') return [];
  try {
    return fs.readdirSync(root).map((entry) => path.join(root, entry, 'node_modules'));
  } catch {
    return [];
  }
});

const defaultRealpath = (candidate: string) => fs.realpathSync.native(candidate);

const VERSION_DIR = /^\d+\.\d+\.\d+$/;
const POINTER = z.object({ version: z.string() });

const safeReaddir = (candidate: string): string[] => {
  try {
    return fs.readdirSync(candidate);
  } catch {
    return [];
  }
};

const safeReadText = (candidate: string): string | null => {
  try {
    return fs.readFileSync(candidate, 'utf8');
  } catch {
    return null;
  }
};

const compareVersionsDesc = (left: string, right: string): number => {
  const a = left.split('.').map((part) => Number.parseInt(part, 10));
  const b = right.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < 3; index += 1) {
    const difference = (b[index] ?? 0) - (a[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

export const managedInstallRoots = (
  root: string,
  readdir: (candidate: string) => string[] = safeReaddir,
  readText: (candidate: string) => string | null = safeReadText,
): string[] => {
  const base = trimmed(root);
  if (!base) return [];
  const versionsRoot = path.join(base, 'versions');
  const versions = readdir(versionsRoot).filter((entry) => VERSION_DIR.test(entry)).sort(compareVersionsDesc);
  if (versions.length === 0) return [];

  let active: string | null = null;
  const pointer = readText(path.join(base, 'current.json'));
  if (pointer) {
    try {
      const parsed = POINTER.safeParse(JSON.parse(pointer));
      if (parsed.success && versions.includes(parsed.data.version)) active = parsed.data.version;
    } catch {
      active = null;
    }
  }

  const ordered = active ? [active, ...versions.filter((version) => version !== active)] : versions;
  return ordered.map((version) => path.join(versionsRoot, version));
};

export const pathDerivedRoots = (
  pathEntries: string[],
  realpath: (candidate: string) => string,
): string[] => {
  const roots: string[] = [];
  const add = (candidate: string) => {
    if (candidate && !roots.includes(candidate)) roots.push(candidate);
  };

  for (const entry of pathEntries) {
    for (const name of CLI_BIN_NAMES) {
      let resolved: string;
      try {
        resolved = realpath(path.join(entry, name));
      } catch {
        continue;
      }
      const marker = `${path.sep}@colbymchenry${path.sep}codegraph${path.sep}`;
      const index = resolved.indexOf(marker);
      if (index > 0) {
        const prefix = resolved.slice(0, index);
        add(path.basename(prefix) === 'node_modules' ? path.dirname(prefix) : prefix);
        continue;
      }
      if (path.basename(entry) === 'bin') {
        const prefix = path.dirname(entry);
        add(prefix);
        add(path.join(prefix, 'lib'));
      }
      add(entry);
    }
  }

  return roots;
};

export const locateCodeGraph = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  homedir: string,
  exists: (candidate: string) => boolean,
  realpath: (candidate: string) => string = defaultRealpath,
): CliCommand | null => {
  const nodeBinary = trimmed(env.OPENCHAMBER_NODE_BINARY) || 'node';
  const override = trimmed(env.OPENCHAMBER_CODEGRAPH_CLI);
  if (override && exists(override)) return { nodeBinary, cliPath: override };
  const roots = [
    ...managedInstallRoots(trimmed(env.OPENCHAMBER_CODEGRAPH_MANAGED_ROOT)),
    ...installRoots(platform, env, homedir),
  ];
  for (const root of [...roots, ...expandPnpmRoots(roots)]) {
    for (const candidate of CLI_CANDIDATES.map((relative) => path.join(root, relative))) {
      if (exists(candidate)) return { nodeBinary, cliPath: candidate };
    }
  }
  const entries = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const root of pathDerivedRoots(entries, realpath)) {
    for (const candidate of CLI_CANDIDATES.map((relative) => path.join(root, relative))) {
      if (exists(candidate)) return { nodeBinary, cliPath: candidate };
    }
  }
  return null;
};

const fileExists = (candidate: string) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

export const locateLocalCodeGraph = () => locateCodeGraph(process.platform, process.env, os.homedir(), fileExists);

type CliAnswer = { failed: boolean; stdout: string; stderr: string };

type CliExec = (
  command: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; cwd?: string; env: NodeJS.ProcessEnv; windowsHide: boolean },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => ChildProcess;

export const runCodeGraph = (
  command: CliCommand,
  args: string[],
  timeoutMs: number = TIMEOUT_MS,
  cwd?: string,
  exec: CliExec = execFile,
): Promise<CliAnswer> => new Promise((resolve) => {
  exec(command.nodeBinary, [command.cliPath, ...args], {
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER,
    cwd,
    env: { ...process.env, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0', NO_COLOR: '1' },
    windowsHide: true,
  }, (error, stdout, stderr) => {
    resolve({ failed: Boolean(error), stdout, stderr });
  });
});

const statusSchema = z.object({
  initialized: z.boolean().optional(),
  version: z.string().optional(),
  projectPath: z.string().optional(),
  fileCount: z.number().optional(),
  nodeCount: z.number().optional(),
  edgeCount: z.number().optional(),
  lastIndexed: z.string().optional(),
  languages: z.array(z.string()).optional(),
  nodesByKind: z.record(z.string(), z.number()).optional(),
});

const symbolSchema = z.object({
  name: z.string(),
  kind: z.string(),
  filePath: z.string(),
  startLine: z.number().optional(),
});

const querySchema = z.array(z.object({
  node: z.object({
    name: z.string(),
    kind: z.string(),
    filePath: z.string(),
    startLine: z.number(),
    endLine: z.number().optional(),
    signature: z.string().nullable().optional(),
    isExported: z.boolean().optional(),
    language: z.string().optional(),
  }).nullable().optional(),
}));

const edgesSchema = z.object({
  symbol: z.string().optional(),
  callers: z.array(symbolSchema).optional(),
  callees: z.array(symbolSchema).optional(),
  affected: z.array(symbolSchema).optional(),
  depth: z.number().optional(),
  nodeCount: z.number().optional(),
  edgeCount: z.number().optional(),
});

const filesSchema = z.array(z.object({
  path: z.string(),
  language: z.string().optional(),
  nodeCount: z.number().optional(),
  size: z.number().optional(),
}));

const cyclesSchema = z.union([
  z.array(z.array(z.string())),
  z.object({ cycles: z.array(z.array(z.string())) }).transform((value) => value.cycles),
]);

const implementationsSchema = z.union([
  z.array(symbolSchema),
  z.object({ implementations: z.array(symbolSchema) }).transform((value) => value.implementations),
  z.object({ results: z.array(symbolSchema) }).transform((value) => value.results),
]);

const TEST_FLAGS = { include: '--tests', exclude: '--no-tests', only: '--tests' } as const;
type TestsFilter = keyof typeof TEST_FLAGS;

const testsFilter = (value: string | null): TestsFilter | null | 'invalid' => {
  if (!value) return null;
  if (value === 'include' || value === 'exclude' || value === 'only') return value;
  return 'invalid';
};

export const isTestPath = (filePath: string): boolean => [
  /(^|\/)(__tests__|tests?)\//,
  /\.(test|spec)\.[^./]+$/,
  /(^|\/)[^/]*[._-](test|spec)\.[^./]+$/,
].some((pattern) => pattern.test(filePath.replace(/\\/g, '/')));

const boundedText = (value: string | null | undefined) => {
  if (!value) return null;
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX)}…` : flat;
};

const queryHits = (value: z.infer<typeof querySchema>) => value.flatMap((entry) => {
  if (!entry.node) return [];
  return [{
    name: entry.node.name,
    kind: entry.node.kind,
    filePath: entry.node.filePath,
    startLine: entry.node.startLine,
    endLine: entry.node.endLine ?? null,
    signature: boundedText(entry.node.signature),
    isExported: entry.node.isExported === true,
    language: entry.node.language ?? null,
  }];
});

const parseJson = <Schema extends z.ZodType>(text: string, schema: Schema): z.infer<Schema> | null => {
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text.slice(start)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

type Failure = { status: number; code: string; message: string };
type Answer = { status: number; body: string };

const ok = <Value>(value: Value): Answer => ({ status: 200, body: JSON.stringify({ ok: true, data: value }) });
const fail = ({ status, code, message }: Failure): Answer => ({ status, body: JSON.stringify({ ok: false, error: { code, message } }) });

const NO_CLI: Failure = { status: 503, code: 'no-cli', message: 'CodeGraph CLI was not found on this machine.' };
const INTERNAL: Failure = { status: 500, code: 'internal', message: 'The CodeGraph service could not answer.' };

const printable = (value: string) => boundedText(value) ?? '';

const NOT_INDEXED = /no (?:codegraph|\.codegraph[/\\]?) index|no \.codegraph|not (?:yet )?initiali[sz]ed|run .{0,40}init/i;
const NODE_UNSUPPORTED = /unsupported node\.js version|codegraph requires node\.js \d+ or newer/i;

const isNodeUnsupported = (answer: CliAnswer): boolean => NODE_UNSUPPORTED.test(`${answer.stderr}\n${answer.stdout}`);

const cliFailure = (answer: CliAnswer): Failure => ({
  status: 502,
  code: isNodeUnsupported(answer)
    ? 'node-unsupported'
    : NOT_INDEXED.test(`${answer.stderr}\n${answer.stdout}`) ? 'not-indexed' : 'cli-failed',
  message: printable(answer.stderr) || printable(answer.stdout) || 'CodeGraph returned no result.',
});

type NodeSupport = { supported: boolean; version: string | null };

const readNodeSupport = (env: NodeJS.ProcessEnv = process.env): NodeSupport => ({
  supported: trimmed(env.OPENCHAMBER_CODEGRAPH_NODE_SUPPORTED) !== '0',
  version: trimmed(env.OPENCHAMBER_CODEGRAPH_NODE_VERSION) || null,
});

const nodeUnsupported = (support: NodeSupport): Failure => ({
  status: 503,
  code: 'node-unsupported',
  message: support.version
    ? `CodeGraph needs Node.js 20–24, but this machine uses Node.js ${support.version}.`
    : 'CodeGraph needs Node.js 20–24.',
});

const requireDirectory = (value: string | null): Failure | null => {
  if (!value) return { status: 400, code: 'bad-directory', message: 'directory is required' };
  if (!path.isAbsolute(value)) return { status: 400, code: 'bad-directory', message: 'directory must be absolute' };
  let directory = false;
  try {
    directory = fs.statSync(value).isDirectory();
  } catch {
    directory = false;
  }
  if (!directory) return { status: 404, code: 'unknown-directory', message: 'directory does not exist' };
  return null;
};

const boundedSymbol = (value: string | null): Failure | null => {
  if (!value || value.trim().length === 0) return { status: 400, code: 'bad-symbol', message: 'symbol is required' };
  if (value.length > TEXT_MAX) return { status: 400, code: 'bad-symbol', message: 'symbol is too long' };
  return null;
};

const parseLimit = (value: string | null, max: number) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : Math.min(LIMIT_DEFAULT, max);
};

type Deps = { locate: () => CliCommand | null; run: typeof runCodeGraph; nodeSupport?: () => NodeSupport };

const handleStatus = async (deps: Deps, directory: string): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return ok({ availability: 'no-cli', initialized: false });
  const answer = await deps.run(command, ['status', '--json', directory], timeoutFor(false), directory);
  if (answer.failed) {
    if (isNodeUnsupported(answer)) return ok({ availability: 'node-unsupported', initialized: false, reason: '' });
    const reason = printable(answer.stderr) || printable(answer.stdout) || 'not-indexed';
    if (NOT_INDEXED.test(reason)) return ok({ availability: 'not-indexed', initialized: false, reason });
    return fail(cliFailure(answer));
  }
  const parsed = parseJson(answer.stdout, statusSchema);
  if (!parsed) return fail(cliFailure(answer));
  const initialized = parsed.initialized !== false;
  return ok({ ...parsed, availability: initialized ? 'ready' : 'not-indexed', initialized });
};

const handleQuery = async (deps: Deps, directory: string, search: string, limit: number): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const answer = await deps.run(command, ['query', search, '--json', '-p', directory, '-l', String(limit)], timeoutFor(false), directory);
  if (answer.failed) return fail(cliFailure(answer));
  const parsed = parseJson(answer.stdout, querySchema);
  return parsed ? ok(queryHits(parsed)) : fail(cliFailure(answer));
};

const handleGraph = async (deps: Deps, directory: string, symbol: string): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const [callers, callees] = await Promise.all([
    deps.run(command, ['callers', symbol, '--json', '-p', directory, '-l', String(GRAPH_LIMIT)], undefined, directory),
    deps.run(command, ['callees', symbol, '--json', '-p', directory, '-l', String(GRAPH_LIMIT)], undefined, directory),
  ]);
  const callerEdges = parseJson(callers.stdout, edgesSchema);
  const calleeEdges = parseJson(callees.stdout, edgesSchema);
  if (!callerEdges && !calleeEdges) return fail(cliFailure(callers.failed ? callers : callees));
  return ok({
    symbol,
    callers: callerEdges?.callers ?? [],
    callees: calleeEdges?.callees ?? [],
  });
};

const handleImpact = async (deps: Deps, directory: string, symbol: string): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const answer = await deps.run(command, ['impact', symbol, '--json', '-p', directory], timeoutFor(true), directory);
  if (answer.failed) return fail(cliFailure(answer));
  const parsed = parseJson(answer.stdout, edgesSchema);
  if (!parsed) return fail(cliFailure(answer));
  return ok({
    symbol,
    depth: parsed.depth ?? 0,
    nodeCount: parsed.nodeCount ?? 0,
    edgeCount: parsed.edgeCount ?? 0,
    affected: parsed.affected ?? [],
  });
};

const handleFiles = async (deps: Deps, directory: string, tests: TestsFilter | null): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const args = ['files', '--json', '-p', directory];
  if (tests) args.push(TEST_FLAGS[tests]);
  const answer = await deps.run(command, args, timeoutFor(false), directory);
  if (answer.failed) return fail(cliFailure(answer));
  const parsed = parseJson(answer.stdout, filesSchema);
  if (!parsed) return fail(cliFailure(answer));
  if (tests === 'only') return ok(parsed.filter((file) => isTestPath(file.path)));
  return ok(parsed);
};

const handleNode = async (deps: Deps, directory: string, symbol: string, file: string | null): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const args = ['node', symbol, '-p', directory];
  if (file) args.push('-f', file);
  const answer = await deps.run(command, args, timeoutFor(false), directory);
  if (answer.failed) return fail(cliFailure(answer));
  return ok(parseNodeOutput(answer.stdout));
};

const handleCycles = async (deps: Deps, directory: string): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const answer = await deps.run(command, ['cycles', '--json', '-p', directory], timeoutFor(true), directory);
  const parsed = parseJson(answer.stdout, cyclesSchema);
  if (!parsed) return fail(cliFailure(answer));
  return ok({ cycles: parsed });
};

const handleImplementations = async (deps: Deps, directory: string, symbol: string): Promise<Answer> => {
  const command = deps.locate();
  if (!command) return fail(NO_CLI);
  const answer = await deps.run(command, ['implementations', symbol, '--json', '-p', directory], timeoutFor(true), directory);
  if (answer.failed) return fail(cliFailure(answer));
  const parsed = parseJson(answer.stdout, implementationsSchema);
  if (!parsed) return fail(cliFailure(answer));
  return ok({ symbol, implementations: parsed });
};

type Route = { path: string; params: URLSearchParams };

const route = async (deps: Deps, { path: routePath, params }: Route): Promise<Answer> => {
  if (routePath === '/health') return ok({ ok: true });
  const directory = params.get('directory');
  const directoryFailure = requireDirectory(directory);
  if (!directory || directoryFailure) return fail(directoryFailure ?? INTERNAL);

  const support = (deps.nodeSupport ?? readNodeSupport)();
  if (!support.supported) {
    if (routePath === '/status') {
      const command = deps.locate();
      if (!command) return ok({ availability: 'no-cli', initialized: false });
      return ok({ availability: 'node-unsupported', initialized: false, reason: support.version ?? '' });
    }
    return fail(nodeUnsupported(support));
  }

  if (routePath === '/status') return handleStatus(deps, directory);
  if (routePath === '/files') {
    const tests = testsFilter(params.get('tests'));
    if (tests === 'invalid') return fail({ status: 400, code: 'bad-tests', message: 'tests must be include, exclude or only' });
    return handleFiles(deps, directory, tests);
  }
  if (routePath === '/cycles') return handleCycles(deps, directory);
  if (routePath === '/node' || routePath === '/implementations') {
    const symbol = params.get('symbol');
    const symbolFailure = boundedSymbol(symbol);
    if (!symbol || symbolFailure) return fail(symbolFailure ?? INTERNAL);
    if (routePath === '/implementations') return handleImplementations(deps, directory, symbol);
    const file = (params.get('file') ?? '').trim();
    if (file.length > TEXT_MAX) return fail({ status: 400, code: 'bad-file', message: 'file is too long' });
    return handleNode(deps, directory, symbol, file || null);
  }
  if (routePath === '/query') {
    const search = (params.get('search') ?? '').trim();
    if (!search) return fail({ status: 400, code: 'bad-search', message: 'search is required' });
    if (search.length > TEXT_MAX) return fail({ status: 400, code: 'bad-search', message: 'search is too long' });
    return handleQuery(deps, directory, search, parseLimit(params.get('limit'), LIMIT_MAX));
  }
  if (routePath === '/graph' || routePath === '/impact') {
    const symbol = params.get('symbol');
    const symbolFailure = boundedSymbol(symbol);
    if (!symbol || symbolFailure) return fail(symbolFailure ?? INTERNAL);
    return routePath === '/graph' ? handleGraph(deps, directory, symbol) : handleImpact(deps, directory, symbol);
  }
  return fail({ status: 404, code: 'not-found', message: 'unknown route' });
};

export const createService = (token: string, deps: Deps) => http.createServer((req, res) => {
  const send = (answer: Answer) => {
    res.writeHead(answer.status, { 'Content-Type': 'application/json' });
    res.end(answer.body);
  };
  if (!token || req.headers.authorization !== `Bearer ${token}`) {
    send(fail({ status: 401, code: 'unauthorized', message: 'bearer token required' }));
    return;
  }
  if (req.method !== 'GET') {
    send(fail({ status: 405, code: 'method-not-allowed', message: 'GET only' }));
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  void route(deps, { path: url.pathname, params: url.searchParams })
    .catch(() => fail(INTERNAL))
    .then(send);
});

const port = Number.parseInt(process.env.OPENCHAMBER_SERVICE_PORT ?? '', 10);
const bootToken = (process.env.OPENCHAMBER_SERVICE_TOKEN ?? '').trim();
if (Number.isInteger(port) && port > 0 && bootToken) {
  createService(bootToken, { locate: locateLocalCodeGraph, run: runCodeGraph }).listen(port, '127.0.0.1');
}
