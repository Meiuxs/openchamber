import path from 'node:path';
import type { RunEntry } from './ledger.js';
import { renderRunDiff } from './record.js';

interface RecordWorkspace {
  run(args: string[], options?: { cwd?: string | undefined }): Promise<{ code: number | null; stdout: string; stderr: string }>;
  diffSince(input: { cwd: string; baseRef: string }): Promise<string>;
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
  diff: string | null;
}

export interface RecordWriterDependencies {
  workspace: RecordWorkspace;
  writeRecord: (input: WriteRecordInput) => Promise<RecordResult>;
  warn: <Cause>(message: string, error?: Cause) => void;
}

export interface RecordContext {
  primaryRemote: string;
}

export type WriteRecordFor = (
  run: RunEntry,
  checkoutPath: string,
  context?: RecordContext | undefined,
) => Promise<RecordResult>;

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

export function createRecordWriter({ workspace, writeRecord, warn }: RecordWriterDependencies): WriteRecordFor {
  const diffFor = async (run: RunEntry, context: RecordContext): Promise<string | null> => {
    if (!run.worktreePath) return null;
    const baseRef = `${context.primaryRemote}/${run.targetBranch ?? ''}`;
    try {
      const diff = await workspace.diffSince({ cwd: run.worktreePath, baseRef });
      return diff.trim().length > 0 ? renderRunDiff({ iid: run.iid, baseRef, diff }) : null;
    } catch (error) {
      warn(`[gitlab-issues] review diff capture failed for #${run.iid}:`, error);
      return null;
    }
  };

  return async (run, checkoutPath, context) => {
    const excludePath = await excludePathFor(workspace, checkoutPath);
    const diff = context ? await diffFor(run, context) : null;
    const result = await writeRecord({ run, checkoutPath, excludePath, diff });
    if (result.diffError) {
      warn(`[gitlab-issues] review diff write failed for #${run.iid}:`, result.diffError);
    }
    return result;
  };
}
