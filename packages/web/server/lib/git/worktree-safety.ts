import { isString } from '../shared/guards.js';

export interface WorktreeRemovalSafety {
  requireClean?: boolean;
}

export interface WorktreeCleanDeps {
  checkPathExists(directory: string): Promise<boolean>;
  runGitCommand(cwd: string, args: string[]): Promise<{
    success: boolean;
    stdout?: string | undefined;
    message?: string | undefined;
  }>;
}

export interface WorktreeRemovalFlags {
  readonly deleteLocalBranch?: unknown;
  readonly requireClean?: unknown;
}

interface CodeFields { code?: unknown }

const hasCodeFields = (value: unknown): value is CodeFields => value != null;

const REMOVAL_CODES = new Set(['WORKTREE_TEARDOWN_FAILED', 'WORKTREE_DIRTY']);

export const worktreeRemovalCodeOf = <Cause>(error: Cause): string | undefined => {
  const code = hasCodeFields(error) ? error.code : undefined;
  return isString(code) && REMOVAL_CODES.has(code) ? code : undefined;
};

export const worktreeRemovalFlagsOf = (fields: WorktreeRemovalFlags | null | undefined) => ({
  deleteLocalBranch: fields?.deleteLocalBranch === true,
  requireClean: fields?.requireClean === true,
});

export interface WorktreeRemovalPrecondition {
  targetDirectory: string;
  targetCanonical: string;
  primaryCanonical: string;
  requireClean: boolean;
  deps: WorktreeCleanDeps;
}

export const assertWorktreeRemovable = async (input: WorktreeRemovalPrecondition): Promise<void> => {
  if (input.targetCanonical === input.primaryCanonical) {
    throw new Error('Cannot remove the primary workspace');
  }
  if (input.requireClean) await assertWorktreeClean(input.targetDirectory, input.deps);
};

export const assertWorktreeClean = async (directory: string, deps: WorktreeCleanDeps): Promise<void> => {
  if (!await deps.checkPathExists(directory)) return;
  const status = await deps.runGitCommand(directory, ['status', '--porcelain']);
  if (!status.success) {
    throw Object.assign(
      new Error(`Could not check whether the worktree has uncommitted changes, so it was kept: ${status.message || 'git status failed'}`),
      { code: 'WORKTREE_DIRTY' },
    );
  }
  if (String(status.stdout || '').trim()) {
    throw Object.assign(
      new Error('The worktree has uncommitted changes, so it was kept. Commit or discard them before deleting the session.'),
      { code: 'WORKTREE_DIRTY' },
    );
  }
};
