import path from 'node:path';
import { isString } from '../shared/guards.js';

export const ARTIFACTS_DIRECTORY_NAME = 'artifacts';

export const resolveArtifactsRoot = (input: {
  configured?: string | null | undefined;
  dataDirectory?: string | null | undefined;
}): string | null => {
  const configured = isString(input.configured) ? input.configured.trim() : '';
  if (configured.length > 0) return path.resolve(configured);
  const dataDirectory = isString(input.dataDirectory) ? input.dataDirectory.trim() : '';
  return dataDirectory.length > 0 ? path.join(dataDirectory, ARTIFACTS_DIRECTORY_NAME) : null;
};
