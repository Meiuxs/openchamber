export interface RemoveGitWorktreePayload {
  directory: string;
  deleteLocalBranch?: boolean;
  requireClean?: boolean;
  teardownCommand?: string;
}
