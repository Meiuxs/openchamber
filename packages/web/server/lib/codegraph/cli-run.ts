import { spawn } from 'node:child_process';

export type CliRunInput = {
  nodeBinary: string;
  cliPath: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  platform?: NodeJS.Platform;
};

export const runCodeGraphCli = ({
  nodeBinary,
  cliPath,
  args,
  cwd,
  env,
  timeoutMs,
}: CliRunInput): Promise<{ code: number | null; stderr: string }> => new Promise((resolveRun) => {
  const child = spawn(nodeBinary, [cliPath, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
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
    child.kill();
    finish(null, `CodeGraph CLI timed out after ${timeoutMs} ms`);
  }, timeoutMs);
  child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  child.on('error', (error) => finish(null, error.message));
  child.on('close', (code) => finish(code));
});
