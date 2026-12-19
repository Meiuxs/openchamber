import * as os from 'node:os';
import * as path from 'node:path';
import { isRecord, isString } from '../shared/object-guards.js';

export type WorktreeLocationSettings = {
  worktreeDirectory?: unknown;
  worktreePerProjectFolder?: unknown;
};

type WorktreeLocationSettingsReader = () => WorktreeLocationSettings | null | undefined | Promise<WorktreeLocationSettings | null | undefined>;

let readWorktreeLocationSettings: WorktreeLocationSettingsReader = () => ({});

export const configureWorktreeLocationSettings = (options: {
  readSettings: WorktreeLocationSettingsReader;
}): void => {
  readWorktreeLocationSettings = options.readSettings;
};

export const resolveWorktreeLocationRoot = (options: {
  primaryWorktree: string;
  worktreeDirectory: unknown;
  worktreePerProjectFolder?: unknown;
  homeDirectory?: string;
}): string | null => {
  const configured = isString(options.worktreeDirectory)
    ? options.worktreeDirectory.trim()
    : '';
  if (!configured) return null;

  const homeDirectory = options.homeDirectory ?? os.homedir();
  const isHomeRelative = configured === '~'
    || configured.startsWith('~/')
    || configured.startsWith('~\\');
  let root: string;
  if (configured === '~') {
    root = path.resolve(homeDirectory);
  } else if (isHomeRelative) {
    root = path.resolve(homeDirectory, configured.slice(2));
  } else {
    root = path.resolve(options.primaryWorktree, configured);
  }

  if (!isHomeRelative && !path.isAbsolute(configured)) {
    return root;
  }

  const perProjectFolder = options.worktreePerProjectFolder !== false;
  const repositoryName = path.basename(path.resolve(options.primaryWorktree));
  return perProjectFolder && repositoryName ? path.join(root, repositoryName) : root;
};

export const resolveOpenChamberWorktreeRoot = async (options: {
  primaryWorktree: string;
}): Promise<string | null> => {
  const settings = await readWorktreeLocationSettings();
  if (!isRecord(settings)) return null;
  return resolveWorktreeLocationRoot({
    primaryWorktree: options.primaryWorktree,
    worktreeDirectory: settings.worktreeDirectory,
    worktreePerProjectFolder: settings.worktreePerProjectFolder,
  });
};
