import fs from 'node:fs/promises';
import path from 'node:path';

const WORKTREE_SHARED_DEPENDENCIES = 'node_modules';

export const linkCheckoutDependencies = async ({ directory, projectDirectory }: { directory: string; projectDirectory?: string | undefined }) => {
  if (!projectDirectory) return false;
  const source = path.join(projectDirectory, WORKTREE_SHARED_DEPENDENCIES);
  const target = path.join(directory, WORKTREE_SHARED_DEPENDENCIES);
  const exists = (candidate: string) => fs.lstat(candidate).then(() => true, () => false);
  if (!await exists(source) || await exists(target)) return false;
  try {
    await fs.symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (error) {
    console.warn('Worktree dependency link failed:', error instanceof Error ? error.message : String(error));
    return false;
  }
};

export const unlinkCheckoutDependencies = async (directory: string) => {
  const target = path.join(directory, WORKTREE_SHARED_DEPENDENCIES);
  const stats = await fs.lstat(target).catch(() => null);
  if (!stats?.isSymbolicLink()) return;
  try {
    await (process.platform === 'win32' ? fs.rmdir(target) : fs.unlink(target));
  } catch (error) {
    console.warn('Worktree dependency link removal failed:', error instanceof Error ? error.message : String(error));
  }
};
