import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import type {
  CodeGraphInstallFailureReason,
  CodeGraphInstallInfo,
  CodeGraphManagedInfo,
  CodeGraphPolicyInfo,
  CodeGraphRegistrySource,
  CodeGraphRuntimeInfo,
  CodeGraphRuntimePayload,
} from './contracts.js';
import { buildInstallArgs, buildIsolatedNpmrc, cleanupStaging, commitManagedInstall, installPaths, stagingPrefix } from './install.js';
import { diagnoseInstallFailure } from './install-failure.js';
import { listManagedVersions, managedCliPath, readManagedInstall, removeManagedVersion, writeManagedPointer } from './managed.js';
import { assertRegistryHosts, redactAuth, resolveNpmCommand, runNpm } from './npm-runner.js';
import type { NpmCommand, NpmRunInput, NpmRunResult } from './npm-runner.js';
import { directorySize } from './health.js';
import { isExactVersion, resolveInstallVersion } from './version.js';

export type CodeGraphInstallErrorCode =
  | 'install-in-progress'
  | 'npm-missing'
  | 'registry-required'
  | 'invalid-version'
  | 'npm-failed'
  | 'install-timeout'
  | 'registry-host-mismatch'
  | 'verify-failed'
  | 'cancelled'
  | 'not-managed';

export class CodeGraphInstallError extends Error {
  readonly code: CodeGraphInstallErrorCode;
  reason: CodeGraphInstallFailureReason | null = null;

  constructor(code: CodeGraphInstallErrorCode, message: string) {
    super(message);
    this.name = 'CodeGraphInstallError';
    this.code = code;
  }
}

export type CodeGraphInstallStart = {
  jobId: string;
  state: 'installing';
  version: string;
  registry: { url: string | null; source: CodeGraphRegistrySource };
};

export type CodeGraphCancelResult = { state: 'cancelled' | 'installing' | 'idle' };

export type CodeGraphInstaller = {
  info(): CodeGraphRuntimePayload;
  install(version?: string): CodeGraphInstallStart;
  cancel(): CodeGraphCancelResult;
  uninstall(version?: string): Promise<{ runtime: CodeGraphRuntimeInfo; managed: CodeGraphManagedInfo }>;
  subscribe(listener: (payload: CodeGraphRuntimePayload) => void): () => void;
};

export type CodeGraphInstallerDeps = {
  dataDirectory: string;
  manager: {
    current(): CodeGraphRuntimeInfo;
    invalidate(): void;
    refresh(): Promise<CodeGraphRuntimeInfo>;
  };
  resolveNpm?: () => NpmCommand | null;
  registry?: () => { url: string | null; source: CodeGraphRegistrySource };
  enterpriseMode?: () => boolean;
  runner?: (input: NpmRunInput) => Promise<NpmRunResult>;
  verify?: (input: { cliPath: string; version: string }) => Promise<boolean>;
  onRuntimeChanged?: () => Promise<void>;
  defaultVersion?: () => string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  installTimeoutMs?: number;
  lifecycleResetMs?: number;
  lineLimit?: number;
  exists?: (candidate: string) => boolean;
};

const DEFAULT_INSTALL_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_LIFECYCLE_RESET_MS = 5_000;
const DEFAULT_LINE_LIMIT = 200;
const LINE_MAX_CHARS = 500;
const PROGRESS_THROTTLE_MS = 500;

const defaultExists = (candidate: string): boolean => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const defaultResolveNpm = (): NpmCommand | null => resolveNpmCommand({ platform: process.platform, env: process.env });

export const createCodeGraphInstaller = ({
  dataDirectory,
  manager,
  resolveNpm = defaultResolveNpm,
  registry = () => ({ url: null, source: 'default' }),
  enterpriseMode = () => false,
  runner,
  verify,
  onRuntimeChanged,
  defaultVersion = () => resolveInstallVersion(),
  env = process.env,
  now = Date.now,
  installTimeoutMs = DEFAULT_INSTALL_TIMEOUT_MS,
  lifecycleResetMs = DEFAULT_LIFECYCLE_RESET_MS,
  lineLimit = DEFAULT_LINE_LIMIT,
  exists = defaultExists,
}: CodeGraphInstallerDeps): CodeGraphInstaller => {
  void cleanupStaging(dataDirectory);
  let state: CodeGraphInstallInfo['state'] = 'idle';
  let jobId: string | null = null;
  let jobVersion: string | null = null;
  let startedAt: number | null = null;
  let finishedAt: number | null = null;
  let failure: CodeGraphInstallInfo['error'] = null;
  const lines: string[] = [];
  const listeners = new Set<(payload: CodeGraphRuntimePayload) => void>();
  const sizes = new Map<string, number | null>();
  const pendingSizes = new Set<string>();
  let controller: AbortController | null = null;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  let lastNotify = 0;

  const managedInfo = (): CodeGraphManagedInfo => {
    const versions = listManagedVersions(dataDirectory);
    for (const install of versions) {
      if (sizes.has(install.prefix) || pendingSizes.has(install.prefix)) continue;
      pendingSizes.add(install.prefix);
      void directorySize(install.prefix)
        .then((size) => sizes.set(install.prefix, size))
        .finally(() => pendingSizes.delete(install.prefix));
    }
    return {
      activeVersion: readManagedInstall(dataDirectory)?.version ?? null,
      versions: versions.map((install) => ({ version: install.version, sizeBytes: sizes.get(install.prefix) ?? null })),
    };
  };

  const policyInfo = (npm: NpmCommand | null): CodeGraphPolicyInfo => {
    const enterprise = enterpriseMode();
    const registryInfo = registry();
    const reason = !npm
      ? 'npm-missing'
      : enterprise && (!registryInfo.url || registryInfo.source === 'default')
        ? 'registry-required'
        : null;
    return { enterpriseMode: enterprise, installAllowed: reason === null, reason };
  };

  const npmInfo = (npm: NpmCommand | null) => ({
    found: npm !== null,
    command: npm ? (npm.viaShell ? npm.prefixArgs[npm.prefixArgs.length - 1] ?? npm.command : npm.command) : null,
  });

  const info = (): CodeGraphRuntimePayload => {
    const npm = resolveNpm();
    return {
      runtime: manager.current(),
      install: { state, jobId, version: jobVersion, startedAt, finishedAt, error: failure, lines: [...lines] },
      npm: npmInfo(npm),
      managed: managedInfo(),
      policy: policyInfo(npm),
    };
  };

  const notify = () => {
    lastNotify = now();
    const payload = info();
    for (const listener of listeners) listener(payload);
  };

  const notifyProgress = () => {
    if (now() - lastNotify >= PROGRESS_THROTTLE_MS) notify();
  };

  const pushLine = (line: string) => {
    lines.push(redactAuth(line).slice(0, LINE_MAX_CHARS));
    if (lines.length > lineLimit) lines.splice(0, lines.length - lineLimit);
    notifyProgress();
  };

  const settle = (next: 'done' | 'failed' | 'cancelled', cause: CodeGraphInstallError | null = null) => {
    state = next;
    failure = cause ? { code: cause.code, message: cause.message, reason: cause.reason } : null;
    finishedAt = now();
    if (resetTimer) clearTimeout(resetTimer);
    if (next === 'done') {
      resetTimer = setTimeout(() => {
        if (state !== next) return;
        state = 'idle';
        jobId = null;
        notify();
      }, lifecycleResetMs);
      resetTimer.unref?.();
    }
    notify();
  };

  const npmEnvironment = (staging: string, registryUrl: string | null): NodeJS.ProcessEnv => {
    const next: NodeJS.ProcessEnv = { ...env };
    for (const key of Object.keys(next)) {
      if (key.toLowerCase().startsWith('npm_config_@colbymchenry')) delete next[key];
    }
    const npmrc = path.join(staging, '.npmrc');
    next.NPM_CONFIG_USERCONFIG = npmrc;
    next.NPM_CONFIG_GLOBALCONFIG = npmrc;
    next.npm_config_userconfig = npmrc;
    next.npm_config_globalconfig = npmrc;
    if (registryUrl) next.NPM_CONFIG_REGISTRY = registryUrl;
    if (registryUrl) next.npm_config_registry = registryUrl;
    next.npm_config_audit = 'false';
    next.npm_config_fund = 'false';
    next.npm_config_progress = 'false';
    next.NO_COLOR = '1';
    next.DO_NOT_TRACK = '1';
    return next;
  };

  const runJob = async ({
    npm,
    version,
    registryUrl,
    signal,
  }: {
    npm: NpmCommand;
    version: string;
    registryUrl: string | null;
    signal: AbortSignal;
  }) => {
    const staging = stagingPrefix(installPaths(dataDirectory), `${process.pid}-${randomUUID().slice(0, 8)}`);
    try {
      await fs.promises.mkdir(staging, { recursive: true });
      if (registryUrl) await fs.promises.writeFile(path.join(staging, '.npmrc'), buildIsolatedNpmrc(registryUrl));

      let foreignRegistryHost = false;
      const result = await (runner ?? runNpm)({
        npm,
        args: [
          ...buildInstallArgs({ staging, version, registry: registryUrl }),
          '--cache',
          path.join(staging, '.npm-cache'),
        ],
        cwd: staging,
        env: npmEnvironment(staging, registryUrl),
        timeoutMs: installTimeoutMs,
        onLine: (line) => {
          if (registryUrl && !assertRegistryHosts([line], registryUrl)) foreignRegistryHost = true;
          pushLine(line);
        },
        signal,
      });

      if (result.cancelled) throw new CodeGraphInstallError('cancelled', 'Installation was cancelled.');
      if (result.timedOut) throw new CodeGraphInstallError('install-timeout', 'npm did not finish in time.');
      if (result.code !== 0) throw new CodeGraphInstallError('npm-failed', `npm exited with code ${result.code ?? 'unknown'}.`);
      if (signal.aborted) throw new CodeGraphInstallError('cancelled', 'Installation was cancelled.');
      if (registryUrl && (foreignRegistryHost || !assertRegistryHosts(lines, registryUrl))) {
        throw new CodeGraphInstallError('registry-host-mismatch', 'npm fetched from a host that is not the configured registry.');
      }

      const cliPath = managedCliPath(staging);
      if (!exists(cliPath)) {
        throw new CodeGraphInstallError('verify-failed', 'The CodeGraph CLI is missing after install.');
      }
      if (verify && !(await verify({ cliPath, version }))) {
        throw new CodeGraphInstallError('verify-failed', `The installed CodeGraph CLI did not report version ${version}.`);
      }
      if (signal.aborted) throw new CodeGraphInstallError('cancelled', 'Installation was cancelled.');

      await fs.promises.rm(path.join(staging, '.npm-cache'), { recursive: true, force: true });
      await commitManagedInstall({ dataDirectory, staging, version });
      sizes.clear();

      manager.invalidate();
      await manager.refresh().catch(() => undefined);
      settle('done');
      await onRuntimeChanged?.()?.catch(() => undefined);
    } catch (cause) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
      sizes.clear();
      const error = cause instanceof CodeGraphInstallError
        ? cause
        : new CodeGraphInstallError('npm-failed', cause instanceof Error ? cause.message : 'Install failed.');
      if (error.code === 'npm-failed' && !error.reason) {
        error.reason = diagnoseInstallFailure(lines) ?? 'unknown';
      }
      settle(error.code === 'cancelled' ? 'cancelled' : 'failed', error);
    } finally {
      controller = null;
    }
  };

  const install = (requested?: string): CodeGraphInstallStart => {
    if (state === 'installing') {
      throw new CodeGraphInstallError('install-in-progress', 'Another CodeGraph install is already running.');
    }
    const version = requested?.trim() ? requested.trim() : defaultVersion();
    if (!isExactVersion(version)) {
      throw new CodeGraphInstallError('invalid-version', 'The CodeGraph version must look like 1.6.7.');
    }
    const npm = resolveNpm();
    if (!npm) throw new CodeGraphInstallError('npm-missing', 'npm was not found on PATH.');
    const registryInfo = registry();
    if (enterpriseMode() && (!registryInfo.url || registryInfo.source === 'default')) {
      throw new CodeGraphInstallError('registry-required', 'Enterprise mode needs a configured npm registry.');
    }

    const nextJobId = randomUUID();
    controller = new AbortController();
    state = 'installing';
    jobId = nextJobId;
    jobVersion = version;
    startedAt = now();
    finishedAt = null;
    failure = null;
    lines.length = 0;
    notify();

    void runJob({ npm, version, registryUrl: registryInfo.url, signal: controller.signal });

    return { jobId: nextJobId, state: 'installing', version, registry: { url: registryInfo.url, source: registryInfo.source } };
  };

  const cancel = (): CodeGraphCancelResult => {
    if (state !== 'installing' || !controller) return { state: 'idle' };
    controller.abort();
    return { state: 'installing' };
  };

  const uninstall = async (requested?: string) => {
    if (state === 'installing') {
      throw new CodeGraphInstallError('install-in-progress', 'Wait for the running install to finish.');
    }
    const versions = listManagedVersions(dataDirectory);
    const requestedVersion = requested?.trim() || null;
    const targets = requestedVersion
      ? [requestedVersion]
      : versions.map((install) => install.version);
    if (targets.length === 0 || targets.some((version) => !isExactVersion(version) || !versions.some((install) => install.version === version))) {
      throw new CodeGraphInstallError('not-managed', 'Only a managed CodeGraph version can be removed.');
    }

    for (const version of targets) await removeManagedVersion(dataDirectory, version);
    sizes.clear();
    const remaining = listManagedVersions(dataDirectory);
    if (remaining.length === 0) {
      await fs.promises.rm(installPaths(dataDirectory).pointer, { force: true });
    } else {
      const active = readManagedInstall(dataDirectory);
      if (active) await writeManagedPointer(dataDirectory, active.version);
    }

    manager.invalidate();
    await manager.refresh().catch(() => undefined);
    await onRuntimeChanged?.()?.catch(() => undefined);

    return { runtime: manager.current(), managed: managedInfo() };
  };

  return {
    info,
    install,
    cancel,
    uninstall,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
