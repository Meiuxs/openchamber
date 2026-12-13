import type { Application, Request } from '../shared/http-contracts.js';
import { isString } from '../shared/object-guards.js';

type GitCommandResultLike = {
  success: boolean;
  stdout: string;
};

type GitRunner = (cwd: string, args: string[]) => Promise<GitCommandResultLike>;

type BranchBaseReader = (directory: string, branch: string) => Promise<{ base: string | null }>;

type RepositoryRootReader = (directory: string) => Promise<string>;

export type BranchComparison = {
  base: string | null;
  ahead: number | null;
  behind: number | null;
};

export type BranchComparisonRequest = {
  directory: string | null;
  branch: string | null;
  base: string | null;
};

export type BranchComparisonResult = {
  status: 200 | 400 | 500;
  body: BranchComparison | { error: string };
};

const EMPTY_COMPARISON: BranchComparison = { base: null, ahead: null, behind: null };

const DEFAULT_BASE_CANDIDATES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'] as const;

const BRANCH_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

const isUsableRef = (value: string): boolean => (
  BRANCH_REF_PATTERN.test(value)
  && !value.includes('..')
  && !value.endsWith('.')
  && !value.endsWith('/')
);

export const parseLeftRightCount = (stdout: string): { ahead: number; behind: number } | null => {
  const parts = stdout.trim().split(/\s+/).map((part) => Number(part));
  if (parts.length !== 2) return null;
  const behind = parts[0];
  const ahead = parts[1];
  if (behind === undefined || ahead === undefined) return null;
  if (!Number.isInteger(behind) || !Number.isInteger(ahead) || behind < 0 || ahead < 0) return null;
  return { ahead, behind };
};

const refResolves = async (runGit: GitRunner, repositoryRoot: string, ref: string): Promise<boolean> => {
  const result = await runGit(repositoryRoot, ['rev-parse', '--verify', '--quiet', ref]);
  return result.success && Boolean(result.stdout.trim());
};

export const resolveBranchComparison = async (input: {
  directory: string;
  branch: string;
  requestedBase?: string | null;
  runGit: GitRunner;
  getBranchBase: BranchBaseReader;
  getRepositoryRoot: RepositoryRootReader;
}): Promise<BranchComparison> => {
  const branch = input.branch.trim();
  if (!branch || branch === 'HEAD' || !isUsableRef(branch)) return EMPTY_COMPARISON;

  let repositoryRoot: string;
  try {
    repositoryRoot = await input.getRepositoryRoot(input.directory);
  } catch {
    return EMPTY_COMPARISON;
  }

  const candidates: string[] = [];
  const requestedBase = input.requestedBase?.trim() ?? '';
  if (requestedBase && isUsableRef(requestedBase)) candidates.push(requestedBase);
  const recorded = await input.getBranchBase(input.directory, branch).catch(() => ({ base: null }));
  if (recorded.base && isUsableRef(recorded.base)) candidates.push(recorded.base);
  candidates.push(...DEFAULT_BASE_CANDIDATES);

  let base: string | null = null;
  for (const candidate of candidates) {
    if (candidate === branch) continue;
    if (await refResolves(input.runGit, repositoryRoot, candidate)) {
      base = candidate;
      break;
    }
  }
  if (!base) return EMPTY_COMPARISON;

  const count = await input.runGit(repositoryRoot, ['rev-list', '--left-right', '--count', `${base}...HEAD`, '--']);
  if (!count.success) return { base, ahead: null, behind: null };
  const parsed = parseLeftRightCount(count.stdout);
  if (!parsed) return { base, ahead: null, behind: null };

  return { base, ahead: parsed.ahead, behind: parsed.behind };
};

export const readBranchComparisonRequest = async (
  request: BranchComparisonRequest,
): Promise<BranchComparisonResult> => {
  const directory = request.directory?.trim() ?? '';
  const branch = request.branch?.trim() ?? '';
  if (!directory || !branch) {
    return { status: 400, body: { error: 'directory and branch parameters are required' } };
  }

  try {
    const { getBranchBase, getRepositoryRoot, runGitCommand } = await import('../git/index.js');
    const body = await resolveBranchComparison({
      directory,
      branch,
      requestedBase: request.base,
      runGit: (cwd, args) => runGitCommand(cwd, args),
      getBranchBase,
      getRepositoryRoot,
    });
    return { status: 200, body };
  } catch (error) {
    console.error('Failed to compare branch with its base:', error);
    return {
      status: 500,
      body: { error: error instanceof Error ? error.message : 'Failed to compare branch with its base' },
    };
  }
};

const queryString = (value: Request['query'][string]): string | null => {
  if (isString(value)) {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isString(item) && item.trim()) return item.trim();
    }
  }
  return null;
};

export function registerForkGitBranchComparisonRoutes(app: Pick<Application, 'get'>): void {
  app.get('/api/git/branch-comparison', async (req, res) => {
    const result = await readBranchComparisonRequest({
      directory: queryString(req.query.directory),
      branch: queryString(req.query.branch),
      base: queryString(req.query.base),
    });
    res.status(result.status).json(result.body);
  });
}
