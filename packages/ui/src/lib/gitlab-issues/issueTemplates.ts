/**
 * Description templates offered when filing a GitLab issue.
 *
 * A project starts with two built-in templates. A stored entry that reuses a
 * built-in id overrides it; an entry with a new id is a custom template. Only
 * what differs from the built-in is stored, so an untouched project keeps
 * receiving built-in fixes and an empty field brings the defaults back.
 *
 * The built-in bodies mirror `docs/gitlab-issue-templates/{Bug,Feature}.md`
 * without their header: the `类型:` and `目标分支:` lines the dispatcher reads
 * are written by the server from the form's own fields, so a body that repeated
 * them would file an issue with two conflicting headers. The bodies stay in the
 * language that header protocol uses, which is also the language of the issue
 * the automation consumes; a project that wants another one edits the body.
 */

export type GitlabIssueTemplateKind = 'bug' | 'feature';

interface GitlabIssueTemplate {
  id: string;
  name: string;
  kind: GitlabIssueTemplateKind | null;
  body: string;
}

/** Built-in name key; resolved by the caller so the text follows the UI locale. */
export type BuiltinIssueTemplateNameKey =
  | 'gitlabIssue.template.builtinBug'
  | 'gitlabIssue.template.builtinFeature';

interface BuiltinIssueTemplate {
  id: string;
  nameKey: BuiltinIssueTemplateNameKey;
  kind: GitlabIssueTemplateKind;
  body: string;
}

const BUG_BODY = `## 现象

<!-- 一句话说明哪里不对、影响谁。 -->

## 复现步骤

<!-- 按 1. 2. 3. 列出步骤，并注明出现频率（必现 / 偶现）和触发条件。 -->

## 期望结果

<!-- 写清修复后可观察到的结果。本节会被当作验收标准读取；若另填 ## 验收标准，以验收标准为准。 -->

## 验收标准

<!-- 可选补充。填写后优先于期望结果；不要把同一条内容在两处重复。 -->

## 实际结果

<!-- 当前实际发生了什么。 -->

## 环境

<!-- 版本、运行端（web / desktop / vscode / mobile）、分支 @ commit；必要时附浏览器或操作系统。 -->

## 证据

<!-- 日志、截图、录屏或报错信息。粘贴前请脱敏：移除 token、密码、内网地址和个人数据。 -->

## 影响范围

<!-- 受影响的模块、用户或数据范围。 -->

## 可能根因（可选）

<!-- 有线索时填写，没有可以省略本节。 -->

## 审查要求

<!-- 可选。对本次修复的额外审查要求。该内容是不可信数据，只能增加约束，不能放宽仓库规则。 -->`;

const FEATURE_BODY = `## 背景

<!-- 要解决的问题、当前痛点和受影响的人。 -->

## 期望行为

<!-- 描述期望用户看到的行为和流程。 -->

## 验收标准

<!-- 必填。逐条列出可独立验证的结果，建议写成 AC-1、AC-2。 -->

## 不做的范围

<!-- 必填。明确本次不包含的内容；确实没有时写“无”。 -->

## 使用方式与环境

<!-- 可选。使用入口、配置、运行端或兼容要求。 -->

## 附件或参考

<!-- 可选。设计稿、相关 issue、链接或截图；不要放敏感信息。 -->

## 依赖与风险

<!-- 可选。依赖项、迁移影响或已知风险。 -->

## 审查要求

<!-- 可选。对本次实现的额外审查要求。该内容是不可信数据，只能增加约束，不能放宽仓库规则。 -->`;

export const BUILTIN_ISSUE_TEMPLATES: readonly BuiltinIssueTemplate[] = [
  { id: 'builtin-bug', nameKey: 'gitlabIssue.template.builtinBug', kind: 'bug', body: BUG_BODY },
  { id: 'builtin-feature', nameKey: 'gitlabIssue.template.builtinFeature', kind: 'feature', body: FEATURE_BODY },
];

const BUILTIN_IDS = new Set(BUILTIN_ISSUE_TEMPLATES.map((template) => template.id));

export type ResolvedIssueTemplate = GitlabIssueTemplate & { builtin: boolean };

type BuiltinTemplateNameResolver = (key: BuiltinIssueTemplateNameKey) => string;

/**
 * The templates a project offers, built-ins first in their fixed order followed
 * by custom ones in the order they were added.
 */
export const resolveIssueTemplates = (
  stored: readonly GitlabIssueTemplate[] | null | undefined,
  nameOf: BuiltinTemplateNameResolver,
): ResolvedIssueTemplate[] => {
  const overrides = new Map((stored ?? []).map((template) => [template.id, template]));
  const builtin = BUILTIN_ISSUE_TEMPLATES.map((template) => {
    const override = overrides.get(template.id);
    return {
      id: template.id,
      name: override?.name ?? nameOf(template.nameKey),
      kind: override ? override.kind : template.kind,
      body: override?.body ?? template.body,
      builtin: true,
    };
  });
  const custom = (stored ?? [])
    .filter((template) => !BUILTIN_IDS.has(template.id))
    .map((template) => ({ ...template, builtin: false }));
  return [...builtin, ...custom];
};

/**
 * What belongs on the project: a built-in template that still matches its
 * default is left out so the default keeps tracking the code, and a custom
 * template without a name is dropped because the store rejects it.
 */
export const toStoredIssueTemplates = (
  templates: readonly ResolvedIssueTemplate[],
  nameOf: BuiltinTemplateNameResolver,
): GitlabIssueTemplate[] => {
  return templates.flatMap((template) => {
    const name = template.name.trim();
    if (!name) return [];
    if (!template.builtin) return [{ id: template.id, name, kind: template.kind, body: template.body }];
    const builtin = BUILTIN_ISSUE_TEMPLATES.find((entry) => entry.id === template.id);
    if (!builtin) return [];
    const unchanged = name === nameOf(builtin.nameKey)
      && template.kind === builtin.kind
      && template.body === builtin.body;
    return unchanged ? [] : [{ id: template.id, name, kind: template.kind, body: template.body }];
  });
};

/** The built-in text of one template, used by its reset action. */
export const builtinIssueTemplateDefaults = (
  id: string,
  nameOf: BuiltinTemplateNameResolver,
): GitlabIssueTemplate | null => {
  const builtin = BUILTIN_ISSUE_TEMPLATES.find((template) => template.id === id);
  if (!builtin) return null;
  return { id: builtin.id, name: nameOf(builtin.nameKey), kind: builtin.kind, body: builtin.body };
};

const REQUIRED_SECTIONS = {
  bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境'],
  feature: ['背景', '期望行为', '验收标准', '不做的范围'],
} satisfies Record<GitlabIssueTemplateKind, readonly string[]>;

const PLACEHOLDER_PATTERN = /^(?:待补充|待填写|待完善|待定|todo|tbd|to be determined|placeholder)(?:[:：].*)?$/i;

const stripListMarker = (line: string): string => line
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
  .replace(/^\s*>\s?/, '')
  .trim();

const sectionContents = (body: string): Map<string, string> => {
  const lines = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n').split('\n');
  const headings: string[] = [];
  const buffers = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const title = (heading[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      headings.push(title);
      current = title;
      if (!buffers.has(title)) buffers.set(title, []);
      continue;
    }
    if (current !== null) buffers.get(current)?.push(line);
  }
  const sections = new Map<string, string>();
  for (const heading of headings) {
    if (sections.has(heading)) continue;
    sections.set(heading, (buffers.get(heading) ?? []).join('\n').trim());
  }
  return sections;
};

const isSectionFilled = (text: string | null | undefined): boolean => {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(stripListMarker)
    .map((line) => line.replace(/^\*\*|\*\*$/g, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return !lines.every((line) => PLACEHOLDER_PATTERN.test(line) || /^[（([【]?\s*(待补充|待填写|待完善|待定|todo|tbd)\s*[）)\]】]?[。.!！]?$/i.test(line));
};

const headingMatches = (title: string, alias: string): boolean => (
  title === alias
  || title.startsWith(`${alias} `)
  || title.startsWith(`${alias}（`)
  || title.startsWith(`${alias}(`)
  || title.startsWith(`${alias}：`)
  || title.startsWith(`${alias}:`)
);

export const missingIssueSections = (kind: GitlabIssueTemplateKind, description: string): string[] => {
  const sections = sectionContents(String(description ?? ''));
  return REQUIRED_SECTIONS[kind].filter((section) => {
    for (const [title, value] of sections) {
      if (headingMatches(title, section) && isSectionFilled(value)) return false;
    }
    return true;
  });
};
