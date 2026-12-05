import path from 'node:path';
import type { ChangeSummary, RunEntry } from './ledger.js';
import { renderRunDiff } from './record.js';

interface RecordWorkspace {
  run(args: string[], options?: { cwd?: string | undefined }): Promise<{ code: number | null; stdout: string; stderr: string }>;
  diffSince(input: { cwd: string; baseRef: string }): Promise<string>;
  describeChanges(input: { cwd: string; baseRef: string }): Promise<ChangeSummary | null>;
}

interface RecordResult {
  path: string;
  written: boolean;
  diffPath?: string | null | undefined;
  diffError?: string | null | undefined;
}

interface WriteRecordInput {
  run: RunEntry;
  checkoutPath: string;
  excludePath: string | null;
  artifactRoot: string | null;
  diff: string | null;
}

export interface RecordWriterDependencies {
  workspace: RecordWorkspace;
  writeRecord: (input: WriteRecordInput) => Promise<RecordResult>;
  warn: <Cause>(message: string, error?: Cause) => void;
  artifactsDirectory?: (() => Promise<string | null>) | undefined;
}

export interface RecordContext {
  primaryRemote: string;
}

export type WriteRecordFor = (
  run: RunEntry,
  checkoutPath: string,
  context?: RecordContext | undefined,
) => Promise<RecordResult>;

export const captureChangeSummary = async (
  workspace: Pick<RecordWorkspace, 'describeChanges'>,
  run: RunEntry,
  context: RecordContext,
): Promise<Partial<Pick<RunEntry, 'changeSummary'>>> => {
  if (!run.worktreePath) return {};
  const baseRef = `${context.primaryRemote}/${run.targetBranch ?? ''}`;
  const summary = await workspace.describeChanges({ cwd: run.worktreePath, baseRef }).catch(() => null);
  return summary ? { changeSummary: summary } : {};
};

const excludePathFor = async (workspace: RecordWorkspace, checkoutPath: string): Promise<string | null> => {
  try {
    const result = await workspace.run(['rev-parse', '--git-path', 'info/exclude'], { cwd: checkoutPath });
    if (result.code !== 0) return null;
    const answer = String(result.stdout ?? '').trim();
    if (!answer) return null;
    return path.isAbsolute(answer) ? answer : path.join(checkoutPath, answer);
  } catch {
    return null;
  }
};

export const MAX_CACHED_REVIEW_DIFFS = 64;

export function createRecordWriter({
  workspace, writeRecord, warn, artifactsDirectory,
}: RecordWriterDependencies): WriteRecordFor {
  const excludePaths = new Map<string, string | null>();
  const diffs = new Map<string, { key: string; diff: string | null }>();
  const keyOf = (run: RunEntry) => `${run.origin}|${run.projectId}|${run.iid}`;

  const rememberDiff = (key: string, entry: { key: string; diff: string | null }): void => {
    diffs.delete(key);
    diffs.set(key, entry);
    while (diffs.size > MAX_CACHED_REVIEW_DIFFS) {
      const oldest = diffs.keys().next().value;
      if (oldest === undefined) return;
      diffs.delete(oldest);
    }
  };

  const excludePathOf = async (checkoutPath: string): Promise<string | null> => {
    if (excludePaths.has(checkoutPath)) return excludePaths.get(checkoutPath) ?? null;
    const resolved = await excludePathFor(workspace, checkoutPath);
    excludePaths.set(checkoutPath, resolved);
    return resolved;
  };

  const diffFor = async (run: RunEntry, context: RecordContext): Promise<string | null> => {
    const key = keyOf(run);
    if (!run.worktreePath) {
      diffs.delete(key);
      return null;
    }
    const baseRef = `${context.primaryRemote}/${run.targetBranch ?? ''}`;
    const stamp = `${run.worktreePath}|${baseRef}|${run.updatedAt ?? ''}`;
    const cached = diffs.get(key);
    if (cached && cached.key === stamp) {
      rememberDiff(key, cached);
      return cached.diff;
    }
    let diff: string | null = null;
    try {
      const current = await workspace.diffSince({ cwd: run.worktreePath, baseRef });
      diff = current.trim().length > 0 ? renderRunDiff({ iid: run.iid, baseRef, diff: current }) : null;
    } catch (error) {
      warn(`[gitlab-issues] review diff capture failed for #${run.iid}:`, error);
    }
    rememberDiff(key, { key: stamp, diff });
    return diff;
  };

  return async (run, checkoutPath, context) => {
    const excludePath = await excludePathOf(checkoutPath);
    const diff = context ? await diffFor(run, context) : null;
    const artifactRoot = artifactsDirectory
      ? await artifactsDirectory().catch(() => null)
      : null;
    const result = await writeRecord({ run, checkoutPath, excludePath, artifactRoot, diff });
    if (result.diffError) {
      warn(`[gitlab-issues] review diff write failed for #${run.iid}:`, result.diffError);
    }
    return result;
  };
}
