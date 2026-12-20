import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import { codeGraphMcpServers, findPackageRoot, installRootOfCli, resolveCodeGraphRuntime, resolveHostNodeBinary } from './provider.js';
import { resolveNodeRuntime } from './node-runtime.js';
import { createCodeGraphRuntimeManager } from './runtime-manager.js';
import { createNodeVersionProbe } from './node-probe.js';
import { runCodeGraphCli } from './cli-run.js';
import { probeIndexHealth } from './health.js';
import { resolveInstallVersion } from './version.js';
import { createCodeGraphService } from './service.js';
import { createCodeGraphInstaller } from './install-service.js';
import type { CodeGraphInstallerDeps } from './install-service.js';
import { registerCodeGraphRoutes } from './routes.js';
import { resolveNpmCommand } from './npm-runner.js';
import { readEnterprisePolicy, readNpmRegistry } from '../enterprise-mode.js';
import { resolveNpmRegistryInfo } from '../npm/npm-registry-config.js';
import type { CodeGraphRegistryInfo, CodeGraphRuntimePayload } from './contracts.js';
import type { CodeGraphRuntime } from './provider.js';
import type { CodeGraphMcpServers } from './provider.js';
import type { Application } from '../shared/http-contracts.js';
import { hasUserCodeGraphMcp, projectDirectoriesFromSettings } from './mcp-conflict.js';

const execFileAsync = promisify(execFile);
const CODEGRAPH_RUN_TIMEOUT_MS = 10 * 60_000;

export type CodeGraphWiringDeps = {
  moduleDirectory: string;
  dataDirectory: string;
  readSettings: () => Promise<{ codegraphEnabled?: unknown; projects?: unknown } | null>;
  readPolicy: () => { codegraph: boolean };
  onStatusChange: (directory: string) => void;
  broadcastUiEvent?: (event: { type: string; properties: object }) => void | Promise<void>;
  onRuntimeChanged?: () => Promise<void>;
};

export type CodeGraphWiring = {
  mcpServers: () => Promise<CodeGraphMcpServers>;
  serviceEnv: () => Record<string, string>;
  registerRoutes: (app: Application, isKnownDirectory: (directory: string) => Promise<boolean>) => void;
};

const canonicalPath = (target: string, pathModule: typeof import('node:path')) => {
  try {
    return pathModule.resolve(fs.realpathSync.native(target));
  } catch {
    return pathModule.resolve(target);
  }
};

export const registerCodeGraphProjectRoutes = (
  wiring: CodeGraphWiring,
  app: Application,
  { path: pathModule, listConfiguredProjects }: {
    path: typeof import('node:path');
    listConfiguredProjects: () => Promise<ReadonlyArray<{ path: string }>>;
  },
) => wiring.registerRoutes(app, async (directory) => {
  const target = canonicalPath(directory, pathModule);
  const projects = await listConfiguredProjects().catch(() => []);
  return projects.some((project) => canonicalPath(project.path, pathModule) === target);
});

const VERSION_PATTERN = /(\d+\.\d+\.\d+)/;

const execFailureSchema = z.object({
  code: z.number().nullable().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});

export const createCodeGraphWiring = ({
  moduleDirectory,
  dataDirectory,
  readSettings,
  readPolicy,
  onStatusChange,
  broadcastUiEvent,
  onRuntimeChanged,
}: CodeGraphWiringDeps): CodeGraphWiring => {
  const nodeBinary = resolveHostNodeBinary({ execPath: process.execPath, env: process.env, isBun: Boolean(process.versions.bun) });
  const packageRoot = findPackageRoot(moduleDirectory);
  const extraEnvironment = process.versions.electron && nodeBinary === process.execPath
    ? { ELECTRON_RUN_AS_NODE: '1' }
    : {};

  const resolve = (): CodeGraphRuntime | null => resolveCodeGraphRuntime({
    execPath: nodeBinary,
    packageRoot,
    env: process.env,
    platform: process.platform,
    homedir: () => os.homedir(),
    dataDirectory,
  });

  const probeVersion = async (runtime: CodeGraphRuntime): Promise<string | null> => {
    try {
      const { stdout } = await execFileAsync(runtime.nodeBinary, [runtime.cliPath, '--version'], {
        timeout: 10_000,
        env: { ...process.env, ...extraEnvironment, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' },
        windowsHide: true,
      });
      return VERSION_PATTERN.exec(stdout)?.[1] ?? null;
    } catch {
      return null;
    }
  };

  const probeNodeVersion = createNodeVersionProbe({ execPath: process.execPath });

  const registryInfo = (): CodeGraphRegistryInfo => {
    const enterpriseMode = readEnterprisePolicy().enterpriseMode;
    const resolved = readNpmRegistry();
    const info = resolveNpmRegistryInfo({
      policyRegistry: enterpriseMode ? resolved : null,
      profileRegistry: enterpriseMode ? null : resolved,
      env: process.env,
      required: enterpriseMode,
    });
    return { url: info.url, source: info.source, required: enterpriseMode };
  };

  const userMcpConflict = async () => {
    const settings = await readSettings().catch(() => null);
    return hasUserCodeGraphMcp({ projectDirectories: projectDirectoriesFromSettings(settings) });
  };

  const manager = createCodeGraphRuntimeManager({
    resolve,
    resolveNode: (runtime) => resolveNodeRuntime({
      execPath: process.execPath,
      env: process.env,
      platform: process.platform,
      isBun: Boolean(process.versions.bun),
      isElectron: Boolean(process.versions.electron),
      codegraphRoots: [runtime?.installRoot, packageRoot].filter((root): root is string => Boolean(root)),
      probeVersion: probeNodeVersion,
    }),
    probeVersion,
    registry: registryInfo,
    userMcpConflict,
    recommendedVersion: () => resolveInstallVersion(process.env),
  });

  const run = async (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
    const runtime = manager.runtime();
    if (!runtime) return { code: null, stderr: 'CodeGraph CLI was not found on this machine.' };
    return runCodeGraphCli({
      nodeBinary: runtime.nodeBinary,
      cliPath: runtime.cliPath,
      args,
      cwd: options.cwd,
      env: { ...options.env, ...extraEnvironment },
      timeoutMs: CODEGRAPH_RUN_TIMEOUT_MS,
    });
  };

  const healthRun = async (args: string[], root: string) => {
    const runtime = manager.runtime();
    if (!runtime) return { code: null, stdout: '', stderr: 'CodeGraph CLI was not found on this machine.' };
    try {
      const { stdout, stderr } = await execFileAsync(runtime.nodeBinary, [runtime.cliPath, ...args], {
        cwd: root,
        timeout: 8_000,
        env: { ...process.env, ...extraEnvironment, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' },
        windowsHide: true,
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failure = execFailureSchema.safeParse(error);
      if (!failure.success) return { code: null, stdout: '', stderr: '' };
      return { code: failure.data.code ?? null, stdout: failure.data.stdout ?? '', stderr: failure.data.stderr ?? '' };
    }
  };

  const service = createCodeGraphService({
    storePath: path.join(dataDirectory, 'codegraph-decisions.json'),
    runtime: manager,
    run,
    onChange: onStatusChange,
    probeHealth: (root) => probeIndexHealth({ root, run: healthRun }),
  });

  const installerDeps: CodeGraphInstallerDeps = {
    dataDirectory,
    manager,
    registry: registryInfo,
    enterpriseMode: () => readEnterprisePolicy().enterpriseMode,
    resolveNpm: () => resolveNpmCommand({ platform: process.platform, env: process.env }),
    verify: async ({ cliPath, version }) => {
      const node = resolveNodeRuntime({
        execPath: process.execPath,
        env: process.env,
        platform: process.platform,
        isBun: Boolean(process.versions.bun),
        isElectron: Boolean(process.versions.electron),
        codegraphRoots: [installRootOfCli(cliPath), packageRoot].filter((root): root is string => Boolean(root)),
        probeVersion: probeNodeVersion,
      });
      try {
        const { stdout } = await execFileAsync(node.binary, [cliPath, '--version'], {
          timeout: 15_000,
          env: { ...process.env, ...extraEnvironment, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' },
          windowsHide: true,
        });
        return VERSION_PATTERN.exec(stdout)?.[1] === version;
      } catch {
        return false;
      }
    },
  };
  if (onRuntimeChanged) installerDeps.onRuntimeChanged = onRuntimeChanged;
  const installer = createCodeGraphInstaller(installerDeps);

  const broadcastRuntime = (payload: CodeGraphRuntimePayload) => {
    void broadcastUiEvent?.({ type: 'openchamber:codegraph-runtime', properties: payload });
  };
  installer.subscribe(broadcastRuntime);
  manager.subscribe(() => broadcastRuntime(installer.info()));

  void manager.refresh();

  return {
    mcpServers: async () => {
      const settings = await readSettings().catch(() => null);
      const info = await manager.refresh();
      const conflict = await hasUserCodeGraphMcp({ projectDirectories: projectDirectoriesFromSettings(settings) });
      return codeGraphMcpServers({
        enabled: readPolicy().codegraph && settings?.codegraphEnabled !== false,
        runtime: manager.runtime(),
        extraEnvironment,
        nodeSupported: info.found && info.node.supported,
        userServerConfigured: conflict,
      });
    },
    serviceEnv: () => {
      const runtime = manager.runtime();
      const info = manager.current();
      const entries: Array<[string, string]> = [
        ['OPENCHAMBER_CODEGRAPH_MANAGED_ROOT', path.join(dataDirectory, 'tools', 'codegraph')],
      ];
      if (runtime) {
        entries.push(
          ['OPENCHAMBER_CODEGRAPH_CLI', runtime.cliPath],
          ['OPENCHAMBER_NODE_BINARY', runtime.nodeBinary],
        );
      }
      if (info.found) {
        entries.push(
          ['OPENCHAMBER_CODEGRAPH_NODE_SUPPORTED', info.node.supported ? '1' : '0'],
          ['OPENCHAMBER_CODEGRAPH_NODE_VERSION', info.node.version ?? ''],
        );
      }
      return Object.fromEntries(entries);
    },
    registerRoutes: (app, isKnownDirectory) => registerCodeGraphRoutes(app, {
      service,
      isKnownDirectory,
      runtimeInfo: () => manager.current(),
      installer,
      installState: () => installer.info().install.state,
      refreshRuntime: async () => {
        await manager.refresh();
      },
      canAutoIndex: async () => readPolicy().codegraph && (await readSettings().catch(() => null))?.codegraphEnabled !== false,
    }),
  };
};
