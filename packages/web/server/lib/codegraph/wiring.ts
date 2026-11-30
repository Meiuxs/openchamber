import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { codeGraphMcpServers, findPackageRoot, resolveCodeGraphRuntime, resolveHostNodeBinary } from './provider.js';
import { createCodeGraphService } from './service.js';
import { registerCodeGraphRoutes } from './routes.js';
import type { CodeGraphMcpServers } from './provider.js';
import type { Application } from '../shared/http-contracts.js';

export type CodeGraphWiringDeps = {
  moduleDirectory: string;
  dataDirectory: string;
  readSettings: () => Promise<{ codegraphEnabled?: unknown } | null>;
  readPolicy: () => { codegraph: boolean };
  onStatusChange: (directory: string) => void;
};

export type CodeGraphWiring = {
  mcpServers: () => Promise<CodeGraphMcpServers>;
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

export const createCodeGraphWiring = ({
  moduleDirectory,
  dataDirectory,
  readSettings,
  readPolicy,
  onStatusChange,
}: CodeGraphWiringDeps): CodeGraphWiring => {
  const nodeBinary = resolveHostNodeBinary({ execPath: process.execPath, env: process.env, isBun: Boolean(process.versions.bun) });
  const runtime = resolveCodeGraphRuntime({
    execPath: nodeBinary,
    packageRoot: findPackageRoot(moduleDirectory),
    env: process.env,
    platform: process.platform,
    homedir: () => os.homedir(),
  });
  const extraEnvironment = process.versions.electron && nodeBinary === process.execPath
    ? { ELECTRON_RUN_AS_NODE: '1' }
    : {};
  const run = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => new Promise<{ code: number | null; stderr: string }>((resolveRun) => {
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
  const service = createCodeGraphService({
    storePath: path.join(dataDirectory, 'codegraph-decisions.json'),
    runtime,
    run,
    onChange: onStatusChange,
  });

  return {
    mcpServers: async () => {
      const settings = await readSettings().catch(() => null);
      return codeGraphMcpServers({
        enabled: readPolicy().codegraph && settings?.codegraphEnabled !== false,
        runtime,
        extraEnvironment,
      });
    },
    registerRoutes: (app, isKnownDirectory) => registerCodeGraphRoutes(app, { service, isKnownDirectory }),
  };
};
