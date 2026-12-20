import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const CODEGRAPH_OPERATION_BUSY_MESSAGE = 'a CodeGraph index operation is already running for this project';

const DEFAULT_STALE_MS = 30 * 60_000;

export type CodeGraphLockDeps = {
  now?: () => number;
  pid?: number;
  staleMs?: number;
  isProcessAlive?: (pid: number) => boolean;
};

export type CodeGraphRootLocks = {
  release: () => void;
};

type LockRecord = { pid: number; root: string; createdAt: number };
type LockFileState = { record: LockRecord | null; mtimeMs: number | null };

const lockRecordSchema = z.object({
  pid: z.number().int().positive(),
  root: z.string(),
  createdAt: z.number(),
});

const defaultIsProcessAlive = (pid: number) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
};

export const codeGraphRootLockPath = (lockDirectory: string, root: string) => {
  const hash = crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32);
  return path.join(lockDirectory, `${hash}.lock`);
};

const readRecord = (filePath: string): LockFileState => {
  try {
    const stat = fs.statSync(filePath);
    const parsed = lockRecordSchema.safeParse(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    return parsed.success
      ? { record: parsed.data, mtimeMs: stat.mtimeMs }
      : { record: null, mtimeMs: stat.mtimeMs };
  } catch {
    return { record: null, mtimeMs: null };
  }
};

const isStaleRecord = (
  filePath: string,
  now: () => number,
  staleMs: number,
  isAlive: (pid: number) => boolean,
) => {
  const { record, mtimeMs } = readRecord(filePath);
  if (!record) return mtimeMs !== null && now() - mtimeMs > 5_000;
  if (now() - record.createdAt > staleMs) return true;
  return !isAlive(record.pid);
};

const tryAcquire = (
  filePath: string,
  root: string,
  pid: number,
  now: () => number,
  staleMs: number,
  isAlive: (pid: number) => boolean,
): boolean => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = `${JSON.stringify({ pid, root, createdAt: now() })}\n`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(filePath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code !== 'EEXIST') throw error;
      if (attempt === 0 && isStaleRecord(filePath, now, staleMs, isAlive)) {
        fs.rmSync(filePath, { force: true });
        continue;
      }
      return false;
    }
  }
  return false;
};

export const acquireCodeGraphRootLocks = (
  roots: readonly string[],
  lockDirectory: string,
  deps: CodeGraphLockDeps = {},
): CodeGraphRootLocks => {
  const now = deps.now ?? Date.now;
  const pid = deps.pid ?? process.pid;
  const staleMs = deps.staleMs ?? DEFAULT_STALE_MS;
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
  const uniqueRoots = [...new Set(roots.map((root) => path.resolve(root)))].sort();
  const acquired: string[] = [];
  try {
    for (const root of uniqueRoots) {
      const lockPath = codeGraphRootLockPath(lockDirectory, root);
      if (!tryAcquire(lockPath, root, pid, now, staleMs, isAlive)) {
        throw new Error(CODEGRAPH_OPERATION_BUSY_MESSAGE);
      }
      acquired.push(lockPath);
    }
  } catch (error) {
    for (const lockPath of acquired) {
      fs.rmSync(lockPath, { force: true });
    }
    throw error;
  }
  return {
    release: () => {
      for (const lockPath of acquired) {
        const { record } = readRecord(lockPath);
        if (!record || record.pid === pid) fs.rmSync(lockPath, { force: true });
      }
    },
  };
};
