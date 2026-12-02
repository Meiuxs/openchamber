import { normalizePath } from './pathNormalization';
import { runtimeFetch } from './runtime-fetch';
import { getNestedRepositoryScanDepth, usesWebNestedRepositoryScan } from './nestedRepositoryScanDepth';

export class GitDirectoriesUnsupportedError extends Error {
  constructor() {
    super('Nested git repository discovery is not supported by this runtime');
    this.name = 'GitDirectoriesUnsupportedError';
  }
}

export type GitDirectoriesCompleteness = 'complete' | 'incomplete' | 'unknown';

export type GitDirectoriesListing = {
  repositories: string[];
  completeness: GitDirectoriesCompleteness;
};

export async function listGitDirectories(root: string): Promise<GitDirectoriesListing> {
  const query: Record<string, string> = { path: root, directory: root };
  if (usesWebNestedRepositoryScan()) {
    query.depth = getNestedRepositoryScanDepth();
  }
  const response = await runtimeFetch('/api/fs/git-dirs', { query });
  if (response.status === 501) {
    throw new GitDirectoriesUnsupportedError();
  }
  if (!response.ok) {
    throw new Error(`Failed to list git directories: ${response.statusText}`);
  }
  // SAFETY: the route is ours (`GET /api/fs/git-dirs`) and answers this exact
  // shape on every 2xx; a malformed body fails the array check below.
  const data = await response.json() as { repositories?: Array<{ path?: string | null }>; complete?: unknown };
  if (!Array.isArray(data?.repositories)) {
    throw new Error('Unexpected git directories response');
  }
  const completeness = data.complete === true ? 'complete' : data.complete === false ? 'incomplete' : 'unknown';
  return {
    repositories: data.repositories
      .map((entry) => normalizePath(entry?.path ?? null))
      .filter((path): path is string => path !== null),
    completeness,
  };
}
