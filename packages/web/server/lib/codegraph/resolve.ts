import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  MAX_SUBPROJECT_CANDIDATES,
  MAX_SUBPROJECT_DEPTH,
  SUBPROJECT_SCAN_SKIP,
  WORKSPACE_MANIFESTS,
} from './contracts.js';
import type { CodeGraphCandidate, CodeGraphResolution } from './contracts.js';
import {
  codegraphIncompleteMarkerPath,
  codegraphIndexDbPath,
  codegraphIndexDirectory,
} from './index-location.js';

const isDirectory = async (target: string) => {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
};

const isFile = async (target: string) => {
  try {
    return (await fs.stat(target)).isFile();
  } catch {
    return false;
  }
};

const isAnything = async (target: string) => {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
};

export const isCodeGraphIndexRoot = async (directory: string): Promise<boolean> => (
  (await isDirectory(codegraphIndexDirectory(directory)))
  && !(await isAnything(codegraphIncompleteMarkerPath(directory)))
  && (await isFile(codegraphIndexDbPath(directory)))
);

export const hasCodeGraphDataDirectory = async (directory: string): Promise<boolean> =>
  isDirectory(codegraphIndexDirectory(directory));

const readDirectoryNames = async (target: string) => {
  try {
    return await fs.readdir(target);
  } catch {
    return [];
  }
};

const canonicalPath = (target: string) => {
  try {
    return syncFs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
};

export type SearchBoundary = {
  stopAt?: string;
};

export const findNearestIndexRoot = async (directory: string, options: SearchBoundary = {}): Promise<string | null> => {
  const start = canonicalPath(directory);
  const root = path.parse(start).root;
  const stopAt = options.stopAt ? canonicalPath(options.stopAt) : null;
  let current = start;
  for (;;) {
    if (await isCodeGraphIndexRoot(current)) return current;
    if (stopAt && current === stopAt) return null;
    if (current === root) return null;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

const hasWorkspaceManifest = async (directory: string) => {
  for (const manifest of WORKSPACE_MANIFESTS) {
    if (await isFile(path.join(directory, manifest))) return true;
  }
  return false;
};

const isEligibleForSubprojectScan = async (base: string) =>
  (await isAnything(path.join(base, '.git'))) || (await hasWorkspaceManifest(base));

const findSearchStopAt = async (base: string, options: SearchBoundary): Promise<string | null> => {
  if (options.stopAt) return canonicalPath(options.stopAt);
  let current = base;
  const root = path.parse(current).root;
  for (;;) {
    if (await isAnything(path.join(current, '.git'))) return current;
    if (current === root) return null;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

const collectIndexedSubprojects = async (base: string) => {
  const found: string[] = [];
  const queue: Array<{ directory: string; depth: number }> = [{ directory: base, depth: 0 }];
  while (queue.length > 0 && found.length < MAX_SUBPROJECT_CANDIDATES) {
    const entry = queue.shift();
    if (!entry) break;
    for (const name of await readDirectoryNames(entry.directory)) {
      if (found.length >= MAX_SUBPROJECT_CANDIDATES) break;
      if (SUBPROJECT_SCAN_SKIP.has(name) || name.startsWith('.')) continue;
      const child = path.join(entry.directory, name);
      if (!(await isDirectory(child))) continue;
      if (await isCodeGraphIndexRoot(child)) {
        found.push(child);
        continue;
      }
      if (entry.depth + 1 < MAX_SUBPROJECT_DEPTH) {
        queue.push({ directory: child, depth: entry.depth + 1 });
      }
    }
  }
  return found;
};

const collectPlainCandidates = async (base: string): Promise<CodeGraphCandidate[]> => {
  const found: CodeGraphCandidate[] = [];
  for (const name of await readDirectoryNames(base)) {
    if (SUBPROJECT_SCAN_SKIP.has(name) || name.startsWith('.') || name.startsWith('.codegraph')) continue;
    const child = path.join(base, name);
    if (!(await isDirectory(child))) continue;
    if (await isCodeGraphIndexRoot(child)) {
      found.push({ path: child, relativePath: path.relative(base, child), reason: 'indexed' });
      continue;
    }
    if (await hasWorkspaceManifest(child)) {
      found.push({ path: child, relativePath: path.relative(base, child), reason: 'manifest' });
    }
  }
  return found;
};

const toCandidates = (base: string, targets: string[], reason: CodeGraphCandidate['reason']): CodeGraphCandidate[] =>
  targets.map((target) => ({ path: target, relativePath: path.relative(base, target), reason }));

export const resolveCodeGraphProject = async (directory: string, options: SearchBoundary = {}): Promise<CodeGraphResolution> => {
  const base = canonicalPath(directory);
  if (base === path.parse(base).root) return { kind: 'refused', base, reason: 'filesystem-root' };
  if (base === canonicalPath(os.homedir())) return { kind: 'refused', base, reason: 'home' };

  const stopAt = await findSearchStopAt(base, options);
  const nearest = await findNearestIndexRoot(base, stopAt ? { stopAt } : {});
  if (nearest) {
    return {
      kind: 'indexed',
      root: nearest,
      viaSubScan: false,
      source: nearest === base ? 'direct' : 'ancestor',
    };
  }

  if (await isEligibleForSubprojectScan(base)) {
    const indexed = await collectIndexedSubprojects(base);
    const [only] = indexed;
    if (indexed.length === 1 && only) return { kind: 'indexed', root: only, viaSubScan: true, source: 'subproject' };
    if (indexed.length > 1) return { kind: 'candidates', base, candidates: toCandidates(base, indexed, 'indexed') };
    return { kind: 'empty', base, eligible: true };
  }

  const plainCandidates = await collectPlainCandidates(base);
  if (plainCandidates.length > 0) {
    return { kind: 'candidates', base, candidates: plainCandidates };
  }
  return { kind: 'empty', base, eligible: false };
};
