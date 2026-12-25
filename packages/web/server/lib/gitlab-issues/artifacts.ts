import os from 'node:os';
import path from 'node:path';
import { isString } from '../shared/guards.js';

export const ARTIFACTS_DIRECTORY_NAME = 'artifacts';

const isAbsolutePath = (value: string): boolean => path.isAbsolute(value) || path.win32.isAbsolute(value);

const expandHome = (value: string): string => {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return value;
};

export const resolveArtifactsRoot = (input: {
  configured?: string | null | undefined;
  dataDirectory?: string | null | undefined;
}): string | null => {
  const configured = isString(input.configured) ? input.configured.trim() : '';
  const dataDirectory = isString(input.dataDirectory) ? input.dataDirectory.trim() : '';
  if (configured.length > 0) {
    const expanded = expandHome(configured);
    if (isAbsolutePath(expanded)) return path.resolve(expanded);
    return dataDirectory.length > 0 ? path.resolve(dataDirectory, expanded) : path.resolve(expanded);
  }
  return dataDirectory.length > 0 ? path.join(dataDirectory, ARTIFACTS_DIRECTORY_NAME) : null;
};
