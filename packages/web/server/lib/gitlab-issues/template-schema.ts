import { isValidGitRefName } from '../shared/git-ref.js';
import { isString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import {
  extractIssueSections, isPlaceholderContent, parseAcceptanceSections, parseSectionItems, sectionText,
  stripHtmlComments,
} from './issue-sections.js';
import { extractIssueRulesSection } from './review-rules.js';

export const ISSUE_KINDS = ['bug', 'feature'] as const;
export type IssueKind = typeof ISSUE_KINDS[number];

export const ISSUE_SOURCES = ['external', 'internal', 'automation'] as const;
export type IssueSource = typeof ISSUE_SOURCES[number];

export const ISSUE_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type IssuePriority = typeof ISSUE_PRIORITIES[number];

export class TemplateError extends Error {
  reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.name = 'TemplateError';
    this.reason = reason;
  }
}

export const isIssueKind = (value: unknown): value is IssueKind => (
  value === 'bug' || value === 'feature'
);

export const isIssueSource = (value: unknown): value is IssueSource => (
  value === 'external' || value === 'internal' || value === 'automation'
);

export const isIssuePriority = (value: unknown): value is IssuePriority => (
  value === 'P0' || value === 'P1' || value === 'P2' || value === 'P3'
);

export const normalizeIssueSource = (value: JsonValue | undefined): IssueSource | null => {
  if (value === undefined || value === null || value === '') return 'external';
  if (!isString(value)) return null;
  const normalized = value.trim().toLowerCase();
  return isIssueSource(normalized) ? normalized : null;
};

export const normalizeIssuePriority = (value: JsonValue | undefined): IssuePriority | null => {
  if (value === undefined || value === null) return null;
  if (!isString(value)) return null;
  const normalized = value.trim().toUpperCase();
  if (!normalized) return null;
  return isIssuePriority(normalized) ? normalized : null;
};

export const splitImpactModules = (value: JsonValue | undefined): string[] => {
  const raw = Array.isArray(value)
    ? value.filter(isString).join(',')
    : isString(value) ? value : '';
  return Array.from(new Set(raw
    .split(/[,，、;；]/)
    .map((entry) => entry.trim().replace(/^`|`$/g, '').trim())
    .filter(Boolean)));
};

const EXTERNAL_REQUIRED = {
  bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境'],
  feature: ['背景', '期望行为', '验收标准', '不做的范围'],
} satisfies Record<IssueKind, readonly string[]>;

const STRICT_REQUIRED = {
  bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境', '证据', '影响模块与范围', '验收标准', '不做的范围', '验证要求', '交付要求'],
  feature: ['背景与目标', '现状', '期望行为', '验收标准', '不做的范围', '影响模块与约束', '依赖与风险', '验证要求', '交付要求'],
} satisfies Record<IssueKind, readonly string[]>;

const aliasesFor = (section: string): readonly string[] => {
  if (section === '影响模块与范围' || section === '影响模块与约束') return [section, '影响模块'];
  if (section === '背景与目标') return [section, '背景'];
  return [section];
};

export const requiredSectionsFor = (kind: IssueKind, source: IssueSource = 'external'): readonly string[] => (
  source === 'external' ? EXTERNAL_REQUIRED[kind] : STRICT_REQUIRED[kind]
);

export const missingRequiredSections = ({
  kind, source = 'external', description,
}: {
  kind: IssueKind;
  source?: IssueSource | undefined;
  description: string | null | undefined;
}): string[] => {
  const { headings, sections } = extractIssueSections(description);
  return requiredSectionsFor(kind, source).filter((title) => (
    isPlaceholderContent(sectionText(headings, sections, aliasesFor(title)))
  ));
};

const headerValue = (description: string, label: string): string | null => {
  const match = new RegExp(`^\\s*${label}:\\s*(.*)$`, 'm').exec(description);
  return match ? (match[1] ?? '').trim() : null;
};

export interface ParsedIssueTemplate {
  kind: IssueKind;
  targetBranch: string;
  source: IssueSource;
  priority: IssuePriority | null;
  impactModules: string[];
  sections: Record<string, string>;
  acceptanceCriteria: string[];
  outOfScope: string;
  reviewRules: string;
  missingSections: string[];
}

export const parseIssueTemplate = (issue: JsonObject | null | undefined): ParsedIssueTemplate => {
  const description = stripHtmlComments(isString(issue?.description) ? issue.description : '');
  const typeMatch = /^\s*类型:\s*(.*)$/m.exec(description);
  const rawKind = typeMatch?.[1]?.trim();
  if (!isIssueKind(rawKind)) {
    throw new TemplateError('invalid-template', 'The issue template type line is missing or invalid');
  }
  const targetMatch = /^\s*目标分支:\s*(.*)$/m.exec(description);
  let targetBranch = '';
  if (targetMatch) {
    const raw = targetMatch[1]?.trim() ?? '';
    const backticked = /^`([^`]*)`$/.exec(raw);
    targetBranch = (backticked ? (backticked[1] ?? '') : raw).trim();
    if (targetBranch && !isValidGitRefName(targetBranch)) {
      throw new TemplateError('branch-missing', `Target branch is not a valid ref: ${targetBranch}`);
    }
  }
  const rawSource = headerValue(description, '来源');
  const source = normalizeIssueSource(rawSource);
  if (!source) {
    throw new TemplateError('invalid-template', `Issue source line is invalid: ${rawSource ?? ''}`);
  }
  const rawPriority = headerValue(description, '优先级');
  const priority = normalizeIssuePriority(rawPriority);
  if (rawPriority && !priority) {
    throw new TemplateError('invalid-template', `Issue priority line is invalid: ${rawPriority}`);
  }
  const { headings, sections } = extractIssueSections(description);
  const headerModules = splitImpactModules(headerValue(description, '影响模块'));
  const bodyModules = parseSectionItems(sectionText(headings, sections, ['影响模块与范围', '影响模块与约束', '影响模块']));
  const impactModules = Array.from(new Set([...headerModules, ...bodyModules]));
  const outOfScopeText = sectionText(headings, sections, ['不做的范围']);
  const outOfScope = isPlaceholderContent(outOfScopeText) ? '' : outOfScopeText;
  return {
    kind: rawKind,
    targetBranch,
    source,
    priority,
    impactModules,
    sections,
    acceptanceCriteria: parseAcceptanceSections(description),
    outOfScope,
    reviewRules: extractIssueRulesSection(description),
    missingSections: missingRequiredSections({ kind: rawKind, source, description }),
  };
};

export interface IssueContract {
  source: IssueSource;
  priority: IssuePriority | null;
  impactModules: string[];
  outOfScope: string;
  acceptanceCriteria: string[];
}

export const buildIssueContract = (
  run: {
    source?: string | null | undefined;
    priority?: string | null | undefined;
    impactModules?: string[] | null | undefined;
    outOfScope?: string | null | undefined;
  } | null | undefined,
  issue: JsonObject | null | undefined,
): IssueContract => {
  let parsed: ParsedIssueTemplate | null = null;
  try {
    parsed = parseIssueTemplate(issue);
  } catch {
    parsed = null;
  }
  const runModules = splitImpactModules(run?.impactModules ?? []);
  const parsedModules = parsed?.impactModules ?? [];
  const source = isIssueSource(run?.source) ? run.source : (parsed?.source ?? 'external');
  const runPriority = normalizeIssuePriority(run?.priority);
  const outOfScope = isString(run?.outOfScope) && run.outOfScope.trim()
    ? run.outOfScope.trim()
    : (parsed?.outOfScope ?? '');
  return {
    source,
    priority: runPriority ?? parsed?.priority ?? null,
    impactModules: runModules.length > 0 ? runModules : parsedModules,
    outOfScope,
    acceptanceCriteria: parsed?.acceptanceCriteria ?? [],
  };
};
