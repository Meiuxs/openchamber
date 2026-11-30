type CodeGraphCandidate = {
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
