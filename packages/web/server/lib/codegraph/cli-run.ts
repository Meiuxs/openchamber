import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

export type CliSpawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export type CliRunInput = {
  nodeBinary: string;
  cliPath: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  platform?: NodeJS.Platform;
  spawnProcess?: CliSpawn;
};

const killProcess = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    return;
  }
};

export const terminateProcessTree = (pid: number | undefined, platform: NodeJS.Platform = process.platform) => {
  if (!pid || pid <= 0) return;
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.on('error', () => killProcess(pid));
    } catch {
      killProcess(pid);
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    killProcess(pid);
  }
};

export const runCodeGraphCli = ({
  nodeBinary,
  cliPath,
  args,
  cwd,
  env,
  timeoutMs,
  spawnProcess = spawn,
}: CliRunInput): Promise<{ code: number | null; stderr: string }> => new Promise((resolveRun) => {
  const child = spawnProcess(nodeBinary, [cliPath, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  let settled = false;
  const finish = (code: number | null, suffix = '') => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveRun({ code, stderr: suffix ? `${stderr}${suffix}` : stderr });
  };
  const timer = setTimeout(() => {
    terminateProcessTree(child.pid);
    finish(null, `CodeGraph CLI timed out after ${timeoutMs} ms`);
  }, timeoutMs);
  child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  child.on('error', (error) => finish(null, error.message));
  child.on('close', (code) => finish(code));
});
