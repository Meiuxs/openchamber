export const CODEGRAPH_DIR_NAME = '.codegraph';

export const WORKSPACE_MANIFESTS = [
  'package.json',
  'pnpm-workspace.yaml',
  'lerna.json',
  'nx.json',
  'turbo.json',
  'go.work',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'settings.gradle',
  'pyproject.toml',
  'composer.json',
  'Gemfile',
  'rush.json',
  'WORKSPACE',
] as const;

export const SUBPROJECT_SCAN_SKIP: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  'coverage',
  '.venv',
  '__pycache__',
  '.idea',
  '.vscode',
]);

export const MAX_SUBPROJECT_DEPTH = 4;
export const MAX_SUBPROJECT_CANDIDATES = 64;

export type CodeGraphCandidate = {
  path: string;
  relativePath: string;
  reason: 'manifest' | 'indexed';
};

export type CodeGraphResolution =
  | { kind: 'indexed'; root: string; viaSubScan: boolean }
  | { kind: 'candidates'; base: string; candidates: CodeGraphCandidate[] }
  | { kind: 'empty'; base: string; eligible: boolean }
  | { kind: 'refused'; base: string; reason: 'filesystem-root' | 'home' };

export type CodeGraphDecision = 'indexed' | 'skipped' | 'dismissed';

export type CodeGraphPhase = 'idle' | 'indexing' | 'ready' | 'failed';

export type CodeGraphStatus = {
  directory: string;
  resolution: CodeGraphResolution;
  phase: CodeGraphPhase;
  decision: CodeGraphDecision | null;
  error: string | null;
};
