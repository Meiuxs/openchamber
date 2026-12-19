import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

type WorktreeStartChild = ChildProcessByStdio<null, Readable, Readable>;

export const spawnWorktreeStartCommand = ({ text, directory, env }: {
  text: string;
  directory: string;
  env: NodeJS.ProcessEnv;
}): WorktreeStartChild => (
  process.platform === 'win32'
    ? spawn('cmd', ['/d', '/s', '/c', `"${text}"`], {
      cwd: directory,
      env,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    : spawn('bash', ['-lc', text], {
      cwd: directory,
      env,
      windowsHide: true,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
);
