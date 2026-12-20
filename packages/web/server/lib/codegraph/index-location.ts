import path from 'node:path';

import { CODEGRAPH_DIR_NAME, CODEGRAPH_INDEX_DB_NAME } from './contracts.js';

export const CODEGRAPH_INCOMPLETE_MARKER = '.openchamber-incomplete';

export const codegraphDirName = (env: NodeJS.ProcessEnv = process.env): string => {
  const raw = (env.CODEGRAPH_DIR ?? '').trim();
  if (!raw) return CODEGRAPH_DIR_NAME;
  const invalid = raw === '.'
    || raw.includes('..')
    || raw.includes('/')
    || raw.includes('\\')
    || path.isAbsolute(raw);
  return invalid ? CODEGRAPH_DIR_NAME : raw;
};

export const codegraphIndexDirectory = (root: string, env: NodeJS.ProcessEnv = process.env): string =>
  path.join(root, codegraphDirName(env));

export const codegraphIndexDbPath = (root: string, env: NodeJS.ProcessEnv = process.env): string =>
  path.join(codegraphIndexDirectory(root, env), CODEGRAPH_INDEX_DB_NAME);

export const codegraphIncompleteMarkerPath = (root: string, env: NodeJS.ProcessEnv = process.env): string =>
  path.join(codegraphIndexDirectory(root, env), CODEGRAPH_INCOMPLETE_MARKER);
