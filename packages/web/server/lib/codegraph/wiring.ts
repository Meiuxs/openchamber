import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import { codeGraphMcpServers, findPackageRoot, installRootOfCli, resolveCodeGraphRuntime, resolveHostNodeBinary } from './provider.js';
import { resolveNodeRuntime } from './node-runtime.js';
import { createCodeGraphRuntimeManager } from './runtime-manager.js';
import { probeIndexHealth } from './health.js';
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

const execFileAsync = promisify(execFile);

export type CodeGraphWiringDeps = {
  moduleDirectory: string;
  dataDirectory: string;
  readSettings: () => Promise<{ codegraphEnabled?: unknown } | null>;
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

export const registerCodeGraphProjectRoutes = (
  wiring: CodeGraphWiring,
  app: Application,
  { path, listConfiguredProjects }: {
    path: typeof import('node:path');
    listConfiguredProjects: () => Promise<ReadonlyArray<{ path: string }>>;
  },
) => wiring.registerRoutes(app, async (directory) => {
  const target = path.resolve(directory);
  const projects = await listConfiguredProjects().catch(() => []);
  return projects.some((project) => path.resolve(project.path) === target);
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
      });
      return VERSION_PATTERN.exec(stdout)?.[1] ?? null;
    } catch {
      return null;
    }
  };

  const probeNodeVersion = (binary: string, env: NodeJS.ProcessEnv): string | null => {
    try {
      const stdout = execFileSync(binary, ['-p', 'process.versions.node'], { timeout: 5_000, env, encoding: 'utf8' });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  };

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
  });

  const run = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => new Promise<{ code: number | null; stderr: string }>((resolveRun) => {
    const runtime = manager.runtime();
    if (!runtime) {
      resolveRun({ code: null, stderr: 'CodeGraph CLI was not found on this machine.' });
      return;
    }
    const child = spawn(runtime.nodeBinary, [runtime.cliPath, ...args], {
      cwd: options.cwd,
      env: { ...options.env, ...extraEnvironment },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => resolveRun({ code: null, stderr: `${stderr}${error.message}` }));
    child.on('close', (code) => resolveRun({ code, stderr }));
  });

  const healthRun = async (args: string[], root: string) => {
    const runtime = manager.runtime();
    if (!runtime) return { code: null, stdout: '', stderr: 'CodeGraph CLI was not found on this machine.' };
    try {
      const { stdout, stderr } = await execFileAsync(runtime.nodeBinary, [runtime.cliPath, ...args], {
        cwd: root,
        timeout: 8_000,
        env: { ...process.env, ...extraEnvironment, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' },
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
      return codeGraphMcpServers({
        enabled: readPolicy().codegraph && settings?.codegraphEnabled !== false,
        runtime: manager.runtime(),
        extraEnvironment,
      });
    },
    serviceEnv: () => {
      const runtime = manager.runtime();
      if (!runtime) return {};
      return { OPENCHAMBER_CODEGRAPH_CLI: runtime.cliPath, OPENCHAMBER_NODE_BINARY: runtime.nodeBinary };
    },
    registerRoutes: (app, isKnownDirectory) => registerCodeGraphRoutes(app, {
      service,
      isKnownDirectory,
      runtimeInfo: () => manager.current(),
      installer,
      installState: () => installer.info().install.state,
    }),
  };
};
