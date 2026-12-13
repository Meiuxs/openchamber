import { isString } from '../shared/guards.js';

export type ReviewTier = 'simple' | 'standard' | 'complex';

export const REVIEW_TIERS: readonly ReviewTier[] = ['simple', 'standard', 'complex'];

export const REVIEW_RISK_SIGNALS = [
  'security',
  'migration',
  'api-contract',
  'cross-module',
  'performance',
  'dependency',
] as const;

export type ReviewRiskSignal = typeof REVIEW_RISK_SIGNALS[number];

export interface TierThresholds {
  simpleMaxFiles: number;
  simpleMaxLines: number;
  complexMinFiles: number;
  complexMinLines: number;
}

export const DEFAULT_TIER_THRESHOLDS: TierThresholds = {
  simpleMaxFiles: 3,
  simpleMaxLines: 60,
  complexMinFiles: 10,
  complexMinLines: 300,
};

export const DEFAULT_SENSITIVE_PATHS: readonly string[] = [
  '**/auth/**',
  '**/security/**',
  '**/migrations/**',
  '**/package.json',
  '**/bun.lock',
  '**/pnpm-lock.yaml',
  '**/package-lock.json',
  '**/.github/**',
  '**/.gitlab-ci.yml',
  '**/Dockerfile',
];

export interface NormalizeTierHintInput {
  hint?: string | null | undefined;
  riskSignals?: string[] | null | undefined;
  simpleReason?: string | null | undefined;
}

const isReviewTier = (value: unknown): value is ReviewTier => (
  value === 'simple' || value === 'standard' || value === 'complex'
);

const isRiskSignal = (value: string): value is ReviewRiskSignal => (
  (REVIEW_RISK_SIGNALS as readonly string[]).includes(value)
);

export const normalizeRiskSignals = (values: string[] | null | undefined): ReviewRiskSignal[] => (
  Array.isArray(values)
    ? values.map((value) => (isString(value) ? value.trim() : '')).filter(isRiskSignal)
    : []
);

export const normalizeTierHint = (input: NormalizeTierHintInput): ReviewTier => {
  const hint = isReviewTier(input.hint) ? input.hint : 'standard';
  if (hint === 'complex') {
    return normalizeRiskSignals(input.riskSignals).length > 0 ? 'complex' : 'standard';
  }
  if (hint === 'simple') {
    return isString(input.simpleReason) && input.simpleReason.trim() ? 'simple' : 'standard';
  }
  return 'standard';
};

const rank: Record<ReviewTier, number> = { simple: 0, standard: 1, complex: 2 };

export const maxTier = (left: ReviewTier, right: ReviewTier): ReviewTier => (
  rank[left] >= rank[right] ? left : right
);

export const nextReviewTier = (tier: ReviewTier): ReviewTier | null => {
  if (tier === 'simple') return 'standard';
  if (tier === 'standard') return 'complex';
  return null;
};

export const reviewTierBudget = (tier: ReviewTier): number => {
  if (tier === 'simple') return 1;
  if (tier === 'standard') return 2;
  return 3;
};

export interface ReviewShape {
  mode: 'single' | 'dual';
  recheck: boolean;
  maxRevisions: number;
}

export const reviewShapeOf = (tier: ReviewTier): ReviewShape => {
  if (tier === 'simple') return { mode: 'single', recheck: false, maxRevisions: 1 };
  if (tier === 'standard') return { mode: 'dual', recheck: false, maxRevisions: 2 };
  return { mode: 'dual', recheck: true, maxRevisions: 3 };
};

const globToRegExp = (glob: string): RegExp => {
  const normalized = glob.replace(/\\/g, '/').trim();
  let pattern = '^';
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index] ?? '';
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        const slashAfter = normalized[index + 2] === '/';
        if (slashAfter) {
          pattern += '(?:.*/)?';
          index += 2;
        } else {
          pattern += '.*';
          index += 1;
        }
      } else {
        pattern += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      pattern += '[^/]';
      continue;
    }
    pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  pattern += '$';
  return new RegExp(pattern);
};

export const matchSensitivePaths = (paths: string[], globs: string[]): string[] => {
  const matchers = (Array.isArray(globs) ? globs : [])
    .map(globToRegExp);
  return (Array.isArray(paths) ? paths : []).filter((path) => {
    const normalized = String(path ?? '').replace(/\\/g, '/');
    return matchers.some((matcher) => matcher.test(normalized));
  });
};

export interface ClassifyReviewTierInput {
  hint: ReviewTier;
  files: number;
  lines: number;
  sensitivePaths: string[];
  thresholds?: TierThresholds | undefined;
}

export const classifyReviewTier = ({
  hint, files, lines, sensitivePaths, thresholds = DEFAULT_TIER_THRESHOLDS,
}: ClassifyReviewTierInput): ReviewTier => {
  if (Array.isArray(sensitivePaths) && sensitivePaths.length > 0) return 'complex';
  const fileCount = Number.isFinite(files) ? Math.max(0, files) : 0;
  const lineCount = Number.isFinite(lines) ? Math.max(0, lines) : 0;
  if (fileCount >= thresholds.complexMinFiles || lineCount >= thresholds.complexMinLines) {
    return 'complex';
  }
  const facts: ReviewTier = fileCount <= thresholds.simpleMaxFiles && lineCount <= thresholds.simpleMaxLines
    ? 'simple'
    : 'standard';
  return maxTier(facts, hint);
};

export interface RuleLine {
  id: string;
  text: string;
}

const stripRuleMarker = (line: string): string => line
  .replace(/^\s*(?:[-*]|\d+[.)])\s+/, '')
  .trim();

export const parseRuleLines = (text: string, prefix: 'project' | 'issue'): RuleLine[] => {
  const lines = String(text ?? '').split(/\r?\n/);
  const rules: RuleLine[] = [];
  for (const line of lines) {
    const cleaned = stripRuleMarker(line);
    if (!cleaned) continue;
    rules.push({ id: `${prefix}:${rules.length + 1}`, text: cleaned });
  }
  return rules;
};

export const truncateRuleText = (text: string, max: number): { text: string; truncated: boolean } => {
  const value = String(text ?? '');
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : value.length;
  if (value.length <= limit) return { text: value, truncated: false };
  return { text: value.slice(0, limit), truncated: true };
};

export interface EffectiveRuleSource {
  id: string;
  source: 'repo' | 'project' | 'issue';
  text: string;
  truncated: boolean;
}

export interface EffectiveRules {
  capturedAt: string;
  baseRef: string;
  sources: EffectiveRuleSource[];
  conflict: boolean;
}

export interface AcceptanceChecklistEntry {
  id: string;
  criterion: string;
  status: 'met' | 'unverified' | 'not-met';
  evidence: string;
  owner: string;
}

const ACCEPTANCE_HEADINGS = ['验收标准', '期望结果'];

export const parseAcceptanceCriteria = (description: string): string[] => {
  const text = String(description ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const results: string[] = [];
  let active = false;
  for (const line of lines) {
    const heading = /^#{1,6}\s*(.+?)\s*$/.exec(line);
    if (heading) {
      const title = heading[1]?.trim() ?? '';
      active = ACCEPTANCE_HEADINGS.some((name) => title === name || title.startsWith(`${name} `));
      continue;
    }
    if (!active) continue;
    const cleaned = stripRuleMarker(line);
    if (!cleaned) continue;
    if (!results.includes(cleaned)) results.push(cleaned);
  }
  return results;
};

export const buildAcceptanceChecklist = (
  criteria: string[],
  fallback: string[] = [],
): AcceptanceChecklistEntry[] => {
  const source = (Array.isArray(criteria) && criteria.length > 0 ? criteria : fallback)
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean);
  const unique = Array.from(new Set(source));
  return unique.map((criterion, index) => ({
    id: `a${index + 1}`,
    criterion,
    status: 'unverified',
    evidence: '',
    owner: '',
  }));
};

export interface ManualVerificationSeed {
  item: string;
  steps: string;
  status: 'pending' | 'confirmed';
  owner: string;
}

const splitManualChecks = (text: string | null | undefined): string[] => String(text ?? '')
  .split(/\r?\n|;/)
  .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim())
  .filter(Boolean);

/**
 * Manual checks come from two places: acceptance items the requirements axis
 * could not verify automatically, and the implementer's own hand-check list.
 * An item already confirmed keeps that status across rounds.
 */
export const buildManualVerification = ({
  checklist, manualChecks = '', owner = '', existing = [],
}: {
  checklist?: AcceptanceChecklistEntry[] | null | undefined;
  manualChecks?: string | null | undefined;
  owner?: string | null | undefined;
  existing?: ManualVerificationSeed[] | null | undefined;
}): ManualVerificationSeed[] => {
  const items = [
    ...(Array.isArray(checklist) ? checklist : [])
      .filter((entry) => entry.status === 'unverified')
      .map((entry) => entry.criterion),
    ...splitManualChecks(manualChecks),
  ].map((item) => String(item ?? '').trim()).filter(Boolean);
  const previous = Array.isArray(existing) ? existing : [];
  return Array.from(new Set(items)).map((item) => {
    const match = previous.find((entry) => entry.item === item);
    if (match) return { item, steps: match.steps, status: match.status, owner: match.owner || (owner ?? '') };
    return { item, steps: '', status: 'pending', owner: String(owner ?? '') };
  });
};

export const mergeAcceptanceChecklist = (
  existing: AcceptanceChecklistEntry[] | null | undefined,
  next: AcceptanceChecklistEntry[],
): AcceptanceChecklistEntry[] => {
  const previous = Array.isArray(existing) ? existing : [];
  return next.map((entry) => {
    const match = previous.find((item) => item.criterion === entry.criterion);
    return match ? { ...entry, ...match, criterion: entry.criterion } : entry;
  });
};
