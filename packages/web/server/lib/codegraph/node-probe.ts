import { execFileSync } from 'node:child_process';

export type NodeVersionRunner = (binary: string, args: string[], options: { timeout: number; env: NodeJS.ProcessEnv; encoding: 'utf8'; windowsHide: boolean }) => string;

export const createNodeVersionProbe = ({
  execPath,
  hostVersion = process.versions.node,
  run = execFileSync,
}: {
  execPath: string;
  hostVersion?: string;
  run?: NodeVersionRunner;
}) => (binary: string, env: NodeJS.ProcessEnv): string | null => {
  if (binary === execPath && hostVersion) return hostVersion;
  try {
    return run(binary, ['-p', 'process.versions.node'], { timeout: 5_000, env, encoding: 'utf8', windowsHide: true }).trim() || null;
  } catch {
    return null;
  }
};
