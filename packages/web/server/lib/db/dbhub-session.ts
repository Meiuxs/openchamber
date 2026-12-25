import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import { z } from 'zod';

import { findWindowsCommandInterpreter, findWindowsPackageManagerShim } from '../package-manager-probe.js';
import { readNpmRegistry } from '../enterprise-mode.js';

const envelopeSchema = z.object({
  jsonrpc: z.string().optional(),
  id: z.union([z.number(), z.string()]).optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

export type DbhubJsonRpcEnvelope = z.infer<typeof envelopeSchema>;

export interface DbhubRpcParams {
  protocolVersion?: string;
  capabilities?: { tools?: { listChanged?: boolean } };
  clientInfo?: { name: string; version: string };
  name?: string;
  arguments?: { sql: string };
}

export interface DbhubRpc {
  request(method: string, params: DbhubRpcParams): Promise<DbhubJsonRpcEnvelope>;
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

type DbhubOutgoingMessage =
  | { jsonrpc: '2.0'; method: string }
  | { jsonrpc: '2.0'; id: number; method: string; params: DbhubRpcParams };

const VERSION_PATTERN = /^(?:latest|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

const numericIdSchema = z.number();

export interface Utf8LineReaderChunk {
  overflow: boolean;
  lines: string[];
}

export interface Utf8LineReader {
  push(chunk: Buffer): Utf8LineReaderChunk;
}

export const createUtf8LineReader = (maxBytes: number): Utf8LineReader => {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  return {
    push(chunk: Buffer): Utf8LineReaderChunk {
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer, 'utf8') > maxBytes) return { overflow: true, lines: [] };
      const lines: string[] = [];
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (line) lines.push(line);
      }
      return { overflow: false, lines };
    },
  };
};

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
  const env = { ...process.env };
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
    let stderrTail = '';
    const stdoutLines = createUtf8LineReader(input.maxStdoutBytes);
    const stderrDecoder = new StringDecoder('utf8');
    let nextId = 1;
    const pending = new Map<number, (response: DbhubJsonRpcEnvelope) => void>();

    const finish = (result: DbhubSessionResult<T>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void killTree(child).finally(() => resolve(result));
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: input.timeoutMessage ?? 'dbhub did not answer in time' });
    }, input.timeoutMs);

    child.on('error', (error) => {
      finish({ ok: false, error: `Could not start npx: ${error.message}` });
    });
    const ready = new Promise<boolean>((resolve) => {
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${stderrDecoder.write(chunk)}`.slice(-2000);
    });

    child.stdin?.on('error', (error: Error) => {
      finish({ ok: false, error: `dbhub input stream failed: ${error.message}` });
    });

    const send = (message: DbhubOutgoingMessage) => {
      if (settled) return;
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`, (error) => {
          if (error) finish({ ok: false, error: `dbhub input stream failed: ${error.message}` });
        });
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : 'dbhub input stream is closed' });
      }
    };

    const request = (method: string, params: DbhubRpcParams): Promise<DbhubJsonRpcEnvelope> => {
      const id = nextId++;
      return new Promise((answer) => {
        pending.set(id, answer);
        send({ jsonrpc: '2.0', id, method, params });
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      const read = stdoutLines.push(chunk);
      if (read.overflow) {
        finish({ ok: false, error: input.overflowMessage ?? 'dbhub produced too much output' });
        return;
      }
      for (const line of read.lines) {
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          continue;
        }
        const envelope = envelopeSchema.safeParse(raw);
        if (!envelope.success) continue;
        const id = numericIdSchema.safeParse(envelope.data.id);
        if (!id.success) continue;
        const answer = pending.get(id.data);
        if (!answer) continue;
        pending.delete(id.data);
        answer(envelope.data);
      }
    });

    child.on('close', () => {
      const stderrTailWithRemainder = `${stderrTail}${stderrDecoder.end()}`.trim();
      finish({ ok: false, error: stderrTailWithRemainder || 'dbhub exited before answering' });
    });

    void (async () => {
      if (!await ready || settled) return;
      try {
        const value = await run({ request, notify: (method) => send({ jsonrpc: '2.0', method }) });
        finish({ ok: true, value });
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
};

const spawnDbhub = (args: string[], env: NodeJS.ProcessEnv) => {
  if (process.platform === 'win32') {
    const shim = findWindowsPackageManagerShim('npx');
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
      detached: true,
    }),
  };
};

const waitForExit = async (child: ReturnType<typeof spawn>, timeoutMs: number): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.off('close', done);
      child.off('exit', done);
      resolve();
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once('close', done);
    child.once('exit', done);
  });
};

const killTree = async (child: ReturnType<typeof spawn>): Promise<void> => {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      await waitForExit(killer, 2500);
    } catch {
      void 0;
    }
    try {
      child.kill();
    } catch {
      void 0;
    }
    await waitForExit(child, 2500);
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      void 0;
    }
  }
  await waitForExit(child, 1000);
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      void 0;
    }
  }
};
