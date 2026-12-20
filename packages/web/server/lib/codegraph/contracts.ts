export const CODEGRAPH_DIR_NAME = '.codegraph';
export const CODEGRAPH_INDEX_DB_NAME = 'codegraph.db';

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
  | { kind: 'indexed'; root: string; viaSubScan: boolean; source: 'direct' | 'ancestor' | 'subproject' }
  | { kind: 'candidates'; base: string; candidates: CodeGraphCandidate[] }
  | { kind: 'empty'; base: string; eligible: boolean }
  | { kind: 'refused'; base: string; reason: 'filesystem-root' | 'home' };

export type CodeGraphDecision = 'indexed' | 'skipped' | 'dismissed';

export type CodeGraphPhase = 'idle' | 'indexing' | 'ready' | 'failed';

export type NodeRuntime = {
  binary: string;
  version: string | null;
  source: 'override' | 'host' | 'host-node' | 'codegraph-bundled';
  supported: boolean;
};

export type CodeGraphRuntimeSource = 'override' | 'bundled' | 'managed' | 'global' | 'path';

export type CodeGraphRegistrySource = 'policy' | 'env' | 'profile' | 'npmrc' | 'default';

export type CodeGraphRegistryInfo = {
  url: string | null;
  source: CodeGraphRegistrySource;
  required: boolean;
};

export type CodeGraphRuntimeInfo = {
  found: boolean;
  source: CodeGraphRuntimeSource | null;
  version: string | null;
  minVersion: string;
  recommendedVersion: string;
  outdated: boolean;
  node: NodeRuntime;
  registry: CodeGraphRegistryInfo;
  userMcpConflict?: boolean;
};

export type CodeGraphIndexHealth = {
  probedAt: number;
  initialized: boolean | null;
  indexVersion: string | null;
  stale: boolean | null;
  fileCount: number | null;
  nodeCount: number | null;
  edgeCount: number | null;
  lastIndexed: string | null;
  skippedFiles: string[];
  sizeBytes: number | null;
};

export type CodeGraphInstallFailureReason =
  | 'version-not-found'
  | 'platform-package-missing'
  | 'registry-unreachable'
  | 'certificate'
  | 'auth'
  | 'disk-full'
  | 'permission'
  | 'integrity'
  | 'unknown';

export type CodeGraphInstallInfo = {
  state: 'idle' | 'installing' | 'done' | 'failed' | 'cancelled';
  jobId: string | null;
  version: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  error: { code: string; message: string; reason?: CodeGraphInstallFailureReason | null } | null;
  lines: string[];
};

export type CodeGraphNpmInfo = {
  found: boolean;
  command: string | null;
};

export type CodeGraphManagedInfo = {
  activeVersion: string | null;
  versions: Array<{ version: string; sizeBytes: number | null }>;
};

export type CodeGraphPolicyInfo = {
  enterpriseMode: boolean;
  installAllowed: boolean;
  reason: 'npm-missing' | 'registry-required' | 'not-allowed' | null;
};

export type CodeGraphRuntimePayload = {
  runtime: CodeGraphRuntimeInfo;
  install: CodeGraphInstallInfo;
  npm: CodeGraphNpmInfo;
  managed: CodeGraphManagedInfo;
  policy: CodeGraphPolicyInfo;
};

export type CodeGraphStatus = {
  directory: string;
  resolution: CodeGraphResolution;
  phase: CodeGraphPhase;
  decision: CodeGraphDecision | null;
  error: string | null;
  runtime?: CodeGraphRuntimeInfo | null;
  health?: CodeGraphIndexHealth | null;
  healthProbing?: boolean;
};
