import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { isString } from '../shared/guards.js';
import { errorCodeOf } from './db-error.js';

export const resolveProjectRoot = async (directory: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  if (!isString(directory) || !path.isAbsolute(directory)) {
    return { ok: false, error: 'A binding needs an absolute project directory' };
  }
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { ok: false, error: 'The project directory is not a directory' };
    }
    return { ok: true, path: await realpath(directory) };
  } catch (error) {
    return { ok: false, error: errorCodeOf(error) === 'ENOENT' ? 'The project directory does not exist' : 'The project directory is unavailable' };
  }
};
