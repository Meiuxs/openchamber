import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type GitVersion = readonly [number, number, number];

export type GitCapabilities = {
  readonly showScope: boolean;
  readonly noObjectNames: boolean;
  readonly noWriteFetchHead: boolean;
  readonly fetchAtomic: boolean;
  readonly restoreSwitch: boolean;
};

const VERSION_PATTERN = /git version (\d+)\.(\d+)(?:\.(\d+))?/;
const VERSION_PROBE_TIMEOUT_MS = 5_000;

const atLeast = (version: GitVersion, major: number, minor: number) => (
  version[0] > major || (version[0] === major && version[1] >= minor)
);

export const parseGitVersion = (output: string): GitVersion | null => {
  const match = VERSION_PATTERN.exec(String(output || ''));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
};

export const MODERN_GIT: GitCapabilities = {
  showScope: true,
  noObjectNames: true,
  noWriteFetchHead: true,
  fetchAtomic: true,
  restoreSwitch: true,
};

export const LEGACY_GIT: GitCapabilities = {
  showScope: false,
  noObjectNames: false,
  noWriteFetchHead: false,
  fetchAtomic: false,
  restoreSwitch: false,
};

export const capabilitiesOf = (version: GitVersion | null): GitCapabilities => {
  if (!version) return MODERN_GIT;
  return {
    showScope: atLeast(version, 2, 26),
    noObjectNames: atLeast(version, 2, 31),
    noWriteFetchHead: atLeast(version, 2, 29),
    fetchAtomic: atLeast(version, 2, 31),
    restoreSwitch: atLeast(version, 2, 23),
  };
};

const resolved = new Map<string, GitCapabilities>();
const pending = new Map<string, Promise<GitCapabilities>>();

export const knownGitCapabilities = (binary: string) => resolved.get(binary) ?? null;

const remember = (binary: string, capabilities: GitCapabilities) => {
  if (!resolved.has(binary)) resolved.set(binary, capabilities);
  pending.delete(binary);
};

export const rememberLegacyGit = (binary: string) => {
  resolved.set(binary, LEGACY_GIT);
  pending.delete(binary);
};

export const gitCapabilities = (binary: string): Promise<GitCapabilities> => {
  const known = resolved.get(binary);
  if (known) return Promise.resolve(known);
  const running = pending.get(binary);
  if (running) return running;
  const probe = execFileAsync(binary, ['--version'], {
    windowsHide: true,
    timeout: VERSION_PROBE_TIMEOUT_MS,
  }).then(
    ({ stdout }) => capabilitiesOf(parseGitVersion(String(stdout || ''))),
    () => capabilitiesOf(null),
  ).then((capabilities) => {
    remember(binary, capabilities);
    return resolved.get(binary) ?? capabilities;
  });
  pending.set(binary, probe);
  return probe;
};

const GLOBAL_OPTIONS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

export const commandIndexOf = (args: readonly string[]) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 1;
      continue;
    }
    if (arg === '--') return -1;
    if (!arg.startsWith('-')) return index;
  }
  return -1;
};

const without = (args: readonly string[], token: string) => args.filter((arg) => arg !== token);

const RESET_OPTIONS = new Set(['-q', '--quiet']);
const CHECKOUT_OPTIONS = new Set([
  '-q', '--quiet', '--progress', '--no-progress',
  '--ours', '--theirs', '-m', '--merge',
  '--ignore-unmerged', '--overlay', '--no-overlay',
]);

const adaptRestore = (args: string[], index: number): string[] => {
  const tail = args.slice(index + 1);
  const separator = tail.indexOf('--');
  if (separator < 0) return args;
  const options = tail.slice(0, separator);
  const paths = tail.slice(separator);
  let staged = false;
  let worktree = false;
  let source: string | null = null;
  const kept: string[] = [];
  for (let position = 0; position < options.length; position += 1) {
    const option = options[position] ?? '';
    if (option === '--staged' || option === '-S') {
      staged = true;
      continue;
    }
    if (option === '--worktree' || option === '-W') {
      worktree = true;
      continue;
    }
    if (option === '--source' || option === '-s') {
      source = options[position + 1] ?? null;
      position += 1;
      continue;
    }
    if (option.startsWith('--source=')) {
      source = option.slice('--source='.length);
      continue;
    }
    kept.push(option);
  }
  if (!staged) worktree = true;
  if (staged) {
    if (!kept.every((option) => RESET_OPTIONS.has(option))) return args;
    if (worktree) {
      if (!kept.every((option) => CHECKOUT_OPTIONS.has(option))) return args;
      return [...args.slice(0, index), 'checkout', source ?? 'HEAD', ...kept, ...paths];
    }
    return [...args.slice(0, index), 'reset', source ?? 'HEAD', ...kept, ...paths];
  }
  if (source) return args;
  if (!kept.every((option) => CHECKOUT_OPTIONS.has(option) || option.startsWith('--conflict='))) return args;
  return [...args.slice(0, index), 'checkout', ...kept, ...paths];
};

const adaptSwitch = (args: string[], index: number): string[] => {
  const tail = args.slice(index + 1).map((option) => {
    if (option === '-c' || option === '--create') return '-b';
    if (option === '-C' || option === '--force-create') return '-B';
    if (option === '--discard-changes') return '--force';
    return option;
  });
  return [...args.slice(0, index), 'checkout', ...tail];
};

export const adaptGitArgs = (args: readonly string[], capabilities: GitCapabilities): string[] => {
  const commandIndex = commandIndexOf(args);
  const command = commandIndex >= 0 ? args[commandIndex] : '';
  let adapted = args.slice();
  if (!capabilities.showScope) adapted = without(adapted, '--show-scope');
  if (!capabilities.noObjectNames) adapted = without(adapted, '--no-object-names');
  if (!capabilities.noWriteFetchHead) adapted = without(adapted, '--no-write-fetch-head');
  if (command === 'fetch' && !capabilities.fetchAtomic) adapted = without(adapted, '--atomic');
  if (!capabilities.restoreSwitch && command === 'restore') return adaptRestore(adapted, commandIndex);
  if (!capabilities.restoreSwitch && command === 'switch') return adaptSwitch(adapted, commandIndex);
  return adapted;
};

export const adaptSpawnArgs = (binary: string, args: readonly string[]): string[] => {
  const capabilities = knownGitCapabilities(binary);
  return capabilities ? adaptGitArgs(args, capabilities) : args.slice();
};

const isFailureObject = (cause: unknown): cause is Record<string, unknown> => (
  cause !== null && typeof cause === 'object'
);

const failureText = (cause: unknown): string => {
  if (!isFailureObject(cause)) return String(cause ?? '');
  return [cause.stderr, cause.message, cause.stdout]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
};

export const isUnknownGitFeature = (text: string) => (
  /unknown (option|switch)|is not a git command|unknown subcommand/i.test(String(text || ''))
);

const sameArgs = (left: readonly string[], right: readonly string[]) => (
  left.length === right.length && left.every((arg, index) => arg === right[index])
);

export const runGitCompat = async <Result>(
  binary: string,
  args: readonly string[],
  run: (args: string[]) => Promise<Result>,
  describe: { failed(result: Result): boolean; text(result: Result): string },
  capabilities?: GitCapabilities,
): Promise<Result> => {
  const effective = capabilities ?? await gitCapabilities(binary);
  const adapted = adaptGitArgs(args, effective);
  const first = await run(adapted);
  if (!describe.failed(first) || !isUnknownGitFeature(describe.text(first))) return first;
  const legacy = adaptGitArgs(args, LEGACY_GIT);
  if (sameArgs(legacy, adapted)) return first;
  rememberLegacyGit(binary);
  return run(legacy);
};

export const runGitCompatOrThrow = async <Result>(
  binary: string,
  args: readonly string[],
  run: (args: string[]) => Promise<Result>,
  capabilities?: GitCapabilities,
): Promise<Result> => {
  const effective = capabilities ?? await gitCapabilities(binary);
  const adapted = adaptGitArgs(args, effective);
  try {
    return await run(adapted);
  } catch (error) {
    if (!isUnknownGitFeature(failureText(error))) throw error;
    const legacy = adaptGitArgs(args, LEGACY_GIT);
    if (sameArgs(legacy, adapted)) throw error;
    rememberLegacyGit(binary);
    return run(legacy);
  }
};

type RawGit = { raw(args: string[]): Promise<string> };

export const addUntrackedPathsIntentToAdd = async (git: RawGit, untracked: string): Promise<void> => {
  const paths = untracked.split('\0').filter(Boolean);
  for (let index = 0; index < paths.length; index += 128) {
    await git.raw(['add', '--intent-to-add', '--', ...paths.slice(index, index + 128)]);
  }
};
