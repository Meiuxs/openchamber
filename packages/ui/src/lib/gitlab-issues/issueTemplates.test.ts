import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  BUILTIN_ISSUE_TEMPLATES,
  builtinIssueTemplateDefaults,
  missingIssueSections,
  resolveIssueTemplates,
  toStoredIssueTemplates,
  type BuiltinIssueTemplateNameKey,
} from './issueTemplates';

const nameOf = (key: BuiltinIssueTemplateNameKey) => (
  key === 'gitlabIssue.template.builtinBug' ? 'Bug report' : 'Feature request'
);

describe('issue templates', () => {
  test('built-in bodies carry no header the server owns', () => {
    // The server prefixes `类型:` and `目标分支:` from the form; a body that
    // repeated them would file an issue with two conflicting headers.
    for (const template of BUILTIN_ISSUE_TEMPLATES) {
      expect(template.body).not.toContain('类型:');
      expect(template.body).not.toContain('目标分支:');
      expect(template.body.startsWith('## ')).toBe(true);
    }
  });

  test('built-in bodies stay in sync with the shared template docs', () => {
    const normalize = (text: string) => text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    const docBody = (name: string) => normalize(readFileSync(
      new URL(`../../../../../docs/gitlab-issue-templates/${name}`, import.meta.url), 'utf8',
    ).replace(/^\s*(类型|目标分支):.*$/gm, ''));
    expect(normalize(BUILTIN_ISSUE_TEMPLATES[0].body)).toBe(docBody('Bug.md'));
    expect(normalize(BUILTIN_ISSUE_TEMPLATES[1].body)).toBe(docBody('Feature.md'));
  });

  test('missingIssueSections lists required sections that are absent or placeholders', () => {
    expect(missingIssueSections('bug', '')).toEqual(['现象', '复现步骤', '期望结果', '实际结果', '环境']);
    expect(missingIssueSections('bug', BUILTIN_ISSUE_TEMPLATES[0].body))
      .toEqual(['现象', '复现步骤', '期望结果', '实际结果', '环境']);
    expect(missingIssueSections('feature', [
      '## 背景', 'need login', '', '## 期望行为', 'login works', '',
      '## 验收标准', '待补充', '', '## 不做的范围', '无',
    ].join('\n'))).toEqual(['验收标准']);
    expect(missingIssueSections('bug', [
      '## 现象', 'login hangs', '', '## 复现步骤', '1. open login', '',
      '## 期望结果', 'login succeeds', '', '## 实际结果', 'login hangs', '', '## 环境', 'web',
    ].join('\n'))).toEqual([]);
    expect(missingIssueSections('feature', [
      '## 背景（现状）', 'need login', '', '## 期望行为', 'login works', '',
      '## 验收标准', '- AC-1 login succeeds', '', '## 不做的范围', '- no redesign',
    ].join('\n'))).toEqual([]);
  });

  test('a project without stored templates offers both built-ins', () => {
    const resolved = resolveIssueTemplates(undefined, nameOf);
    expect(resolved.map((entry) => entry.id)).toEqual(['builtin-bug', 'builtin-feature']);
    expect(resolved.map((entry) => entry.name)).toEqual(['Bug report', 'Feature request']);
    expect(resolved.every((entry) => entry.builtin)).toBe(true);
  });

  test('a stored entry with a built-in id overrides it, a new id appends', () => {
    const resolved = resolveIssueTemplates([
      { id: 'builtin-bug', name: 'Our bug', kind: 'feature', body: '## Mine' },
      { id: 'custom-1', name: 'Team', kind: null, body: '## Team' },
    ], nameOf);

    expect(resolved).toHaveLength(3);
    expect(resolved[0]).toMatchObject({ id: 'builtin-bug', name: 'Our bug', kind: 'feature', body: '## Mine' });
    expect(resolved[2]).toMatchObject({ id: 'custom-1', name: 'Team', kind: null, builtin: false });
  });

  test('untouched built-ins store nothing, an edited built-in stores the whole entry', () => {
    const untouched = resolveIssueTemplates(undefined, nameOf);
    expect(toStoredIssueTemplates(untouched, nameOf)).toEqual([]);

    const edited = resolveIssueTemplates(undefined, nameOf);
    edited[0] = { ...edited[0], body: '## Custom' };
    expect(toStoredIssueTemplates(edited, nameOf)).toEqual([
      { id: 'builtin-bug', name: 'Bug report', kind: 'bug', body: '## Custom' },
    ]);
  });

  test('a nameless custom template is dropped and reset restores the default text', () => {
    const withBlank = [
      ...resolveIssueTemplates(undefined, nameOf),
      { id: 'custom-2', name: '   ', kind: null, body: '', builtin: false },
    ];
    expect(toStoredIssueTemplates(withBlank, nameOf)).toEqual([]);
    expect(builtinIssueTemplateDefaults('builtin-feature', nameOf)).toMatchObject({
      id: 'builtin-feature',
      name: 'Feature request',
      kind: 'feature',
    });
  });
});
