import type { ChangeSummary, RunEntry } from './ledger.js';
import { recordExists, recordPathFor, removeRunArtifacts, renderRunDiff } from './record.js';

interface RecordWorkspace {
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
  artifactRoot: string | null;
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
  context?: RecordContext | undefined,
  artifactRoot?: string | null | undefined,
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

export const MAX_CACHED_REVIEW_DIFFS = 64;

export const pruneRunArtifacts = async (
  resolveRoot: () => Promise<string | null>,
  entry: RunEntry,
): Promise<void> => {
  const artifactRoot = await resolveRoot();
  await removeRunArtifacts({ artifactRoot, projectPath: entry.projectPath ?? '', iid: entry.iid });
};

export interface RecordSweeperInput {
  list: () => Promise<RunEntry[]>;
  artifactRoot: () => Promise<string | null>;
  select: (run: RunEntry) => boolean;
  contextFor: (run: RunEntry) => RecordContext | undefined;
  writeRecordFor: WriteRecordFor;
  written: Map<string, string>;
  /** Extra state, such as the attachment listing, that must invalidate the cached record. */
  stampExtra?: ((run: RunEntry, artifactRoot: string | null) => Promise<string>) | undefined;
  stopped: () => boolean;
  warn: <Cause>(message: string, error?: Cause) => void;
}

export const createRecordSweeper = (input: RecordSweeperInput) => async (): Promise<void> => {
  const artifactRoot = await input.artifactRoot();
  const seen = new Set<string>();
  for (const run of await input.list()) {
    if (input.stopped()) return;
    if (!input.select(run)) continue;
    const key = `${run.origin}|${run.projectId}|${run.iid}`;
    seen.add(key);
    const extra = input.stampExtra ? await input.stampExtra(run, artifactRoot).catch(() => '') : '';
    const stamp = `${artifactRoot ?? ''}|${run.updatedAt ?? ''}|${extra}`;
    if (input.written.get(key) === stamp) {
      const recordPath = recordPathFor({ artifactRoot, projectPath: run.projectPath ?? '', iid: run.iid });
      if (await recordExists(recordPath).catch(() => null)) continue;
    }
    try {
      await input.writeRecordFor(run, input.contextFor(run), artifactRoot);
      input.written.set(key, stamp);
    } catch (error) {
      input.warn(`[gitlab-issues] delivery record write failed for #${run.iid}:`, error);
    }
  }
  for (const key of input.written.keys()) {
    if (!seen.has(key)) input.written.delete(key);
  }
};

export function createRecordWriter({
  workspace, writeRecord, warn,
}: RecordWriterDependencies): WriteRecordFor {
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

  return async (run, context, artifactRoot) => {
    const diff = context ? await diffFor(run, context) : null;
    const result = await writeRecord({ run, artifactRoot: artifactRoot ?? null, diff });
    if (result.diffError) {
      warn(`[gitlab-issues] review diff write failed for #${run.iid}:`, result.diffError);
    }
    return result;
  };
}
