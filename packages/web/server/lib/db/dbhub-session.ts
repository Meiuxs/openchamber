import { spawn } from 'node:child_process';

import { findWindowsCommandInterpreter, findWindowsPackageManagerShim } from '../package-manager-probe.js';
import { readNpmRegistry } from '../enterprise-mode.js';

export interface DbhubJsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

export interface DbhubRpc {
  request(method: string, params: Record<string, unknown>): Promise<DbhubJsonRpcResponse>;
  notify(method: string): void;
}

export interface DbhubSessionInput {
  configPath: string;
  packageSpec: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  timeoutMessage?: string;
  overflowMessage?: string;
}

export type DbhubSessionResult<T> = { ok: true; value: T } | { ok: false; error: string };

const VERSION_PATTERN = /^(?:latest|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

export const packageSpecFor = (
  requestedVersion: string,
): { ok: true; spec: string } | { ok: false; error: string } => {
  const version = requestedVersion.trim() === '' ? 'latest' : requestedVersion.trim();
  if (!VERSION_PATTERN.test(version)) {
    return { ok: false, error: `Invalid dbhub version "${version}". Use a version like 2.1.0 or latest.` };
  }
  return { ok: true, spec: version === 'latest' ? '@bytebase/dbhub' : `@bytebase/dbhub@${version}` };
};

export const runDbhubSession = async <T>(
  input: DbhubSessionInput,
  run: (rpc: DbhubRpc) => Promise<T>,
): Promise<DbhubSessionResult<T>> => {
  const args = ['-y', input.packageSpec, '--config', input.configPath, '--transport', 'stdio'];
  const env: Record<string, string> = { ...process.env as Record<string, string> };
  const registry = readNpmRegistry();
  if (registry) env.npm_config_registry = registry;

  return await new Promise<DbhubSessionResult<T>>((resolve) => {
    const launch = spawnDbhub(args, env);
    if ('error' in launch) {
      resolve({ ok: false, error: launch.error });
      return;
    }
    const child = launch.child;

    let settled = false;
    let buffer = '';
    let stderrTail = '';
    let nextId = 1;
    const pending = new Map<number, (response: DbhubJsonRpcResponse) => void>();

    const finish = (result: DbhubSessionResult<T>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: input.timeoutMessage ?? 'dbhub did not answer in time' });
    }, input.timeoutMs);

    child.on('error', (error) => {
      finish({ ok: false, error: `Could not start npx: ${error.message}` });
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2000);
    });

    const send = (message: Record<string, unknown>) => {
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`);
      } catch {
        // the close handler reports the failure
      }
    };

    const request = (method: string, params: Record<string, unknown>): Promise<DbhubJsonRpcResponse> => {
      const id = nextId++;
      return new Promise((answer) => {
        pending.set(id, answer);
        send({ jsonrpc: '2.0', id, method, params });
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString('utf8');
      if (buffer.length > input.maxStdoutBytes) {
        finish({ ok: false, error: input.overflowMessage ?? 'dbhub produced too much output' });
        return;
      }
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        let parsed: DbhubJsonRpcResponse;
        try {
          parsed = JSON.parse(line) as DbhubJsonRpcResponse;
        } catch {
          continue;
        }
        if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
          const answer = pending.get(parsed.id);
          if (answer) {
            pending.delete(parsed.id);
            answer(parsed);
          }
        }
      }
    });

    child.on('close', () => {
      finish({ ok: false, error: stderrTail.trim() || 'dbhub exited before answering' });
    });

    void (async () => {
      try {
        const value = await run({ request, notify: (method) => send({ jsonrpc: '2.0', method }) });
        finish({ ok: true, value });
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
};

const spawnDbhub = (args: string[], env: Record<string, string>) => {
  if (process.platform === 'win32') {
    const shim = findWindowsPackageManagerShim('npx') ?? findWindowsPackageManagerShim('npm');
    const interpreter = findWindowsCommandInterpreter();
    if (!shim || !interpreter) {
      return { error: 'Could not locate npx on PATH. Install Node.js or add its directory to PATH.' };
    }
    const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
    const line = [quote(shim), ...args.map(quote)].join(' ');
    return {
      child: spawn(interpreter, ['/d', '/s', '/c', `"${line}"`], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'] as const,
        windowsHide: true,
        windowsVerbatimArguments: true,
      }),
    };
  }
  return {
    child: spawn('npx', args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'] as const,
      windowsHide: true,
    }),
  };
};

const killTree = (child: ReturnType<typeof spawn>): void => {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
    } catch {
      // fall through to the direct kill
    }
  }
  try {
    child.kill();
  } catch {
    // already gone
  }
};
