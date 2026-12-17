import path from 'node:path';

import type { NodeRuntime } from './contracts.js';
import { isSupportedNodeVersion } from './version.js';

export type NodeVersionProbe = (binary: string, env: NodeJS.ProcessEnv) => string | null;

export type NodeRuntimeInput = {
  execPath: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  isBun: boolean;
  isElectron: boolean;
  codegraphRoots: string[];
  probeVersion: NodeVersionProbe;
  arch?: string;
};

const executableName = (platform: NodeJS.Platform) => (platform === 'win32' ? 'node.exe' : 'node');

const bundledCandidates = (roots: string[], platform: NodeJS.Platform, arch: string): string[] => roots.flatMap((root) => {
  const executable = executableName(platform);
  const platformPackage = `codegraph-${platform}-${arch}`;
  return [
    path.join(root, 'current', executable),
    path.join(root, 'current', 'bin', 'node'),
    path.join(root, 'node_modules', '@colbymchenry', platformPackage, executable),
    path.join(root, 'node_modules', '@colbymchenry', 'codegraph', 'node_modules', '@colbymchenry', platformPackage, executable),
  ];
});

export const resolveNodeRuntime = ({
  execPath,
  env,
  platform,
  isBun,
  isElectron,
  codegraphRoots,
  probeVersion,
  arch = process.arch,
}: NodeRuntimeInput): NodeRuntime => {
  const probeEnv = isElectron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
  const override = (env.OPENCHAMBER_NODE_BINARY ?? '').trim();
  if (override) {
    const version = probeVersion(override, probeEnv);
    return { binary: override, version, source: 'override', supported: isSupportedNodeVersion(version) };
  }

  const hostBinary = isBun ? 'node' : execPath;
  const hostSource = isBun ? 'host-node' : 'host';
  const hostVersion = probeVersion(hostBinary, probeEnv);
  if (isSupportedNodeVersion(hostVersion)) {
    return { binary: hostBinary, version: hostVersion, source: hostSource, supported: true };
  }

  for (const candidate of bundledCandidates(codegraphRoots, platform, arch)) {
    const version = probeVersion(candidate, env);
    if (isSupportedNodeVersion(version)) {
      return { binary: candidate, version, source: 'codegraph-bundled', supported: true };
    }
  }

  return { binary: hostBinary, version: hostVersion, source: hostSource, supported: false };
};
