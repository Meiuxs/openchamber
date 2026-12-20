import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildBody, missingSections, parseArgs, sectionsFor,
} from '../../../../../.agents/skills/gitlab-issue-create/scripts/create-issue.mjs';

const docHeadings = (name) => readFileSync(
  new URL(`../../../../../docs/gitlab-issue-templates/${name}`, import.meta.url), 'utf8',
)
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1])
  .filter(Boolean);

const internalBugBody = [
  '## 现象', 'login hangs', '',
  '## 复现步骤', '1. open login', '',
  '## 期望结果', 'login succeeds', '',
  '## 实际结果', 'login hangs', '',
  '## 环境', 'web', '',
  '## 证据', 'trace', '',
  '## 影响模块与范围', '- login', '',
  '## 验收标准', '- AC-1 login succeeds', '',
  '## 不做的范围', '- no redesign', '',
  '## 验证要求', 'bun test', '',
  '## 交付要求', 'update docs',
].join('\n');

describe('create-issue helper script', () => {
  it('reads the source, priority, and impact-modules options', () => {
    const args = parseArgs([
      '--kind', 'bug', '--source', 'internal', '--priority', 'p1',
      '--impact-modules', 'packages/ui,packages/web', '--body-file', 'issue.md',
    ]);
    expect(args).toMatchObject({
      kind: 'bug',
      source: 'internal',
      priority: 'p1',
      impactModules: 'packages/ui,packages/web',
      bodyFile: 'issue.md',
    });
  });

  it('keeps its section skeletons in sync with the shared template docs', () => {
    expect(sectionsFor('bug', 'external')).toEqual(docHeadings('Bug.md'));
    expect(sectionsFor('feature', 'external')).toEqual(docHeadings('Feature.md'));
    expect(sectionsFor('bug', 'internal')).toEqual(docHeadings('Internal-Bug.md'));
    expect(sectionsFor('feature', 'internal')).toEqual(docHeadings('Internal-Feature.md'));
  });

  it('writes optional header lines and leaves them out when empty', () => {
    const body = buildBody({
      kind: 'bug',
      targetBranch: 'release/2.8',
      body: internalBugBody,
      source: 'internal',
      priority: 'P1',
      impactModules: ['packages/ui', 'packages/web'],
    });
    expect(body).toBe([
      '类型: bug', '目标分支: `release/2.8`', '来源: internal', '优先级: P1',
      '影响模块: packages/ui, packages/web', '', internalBugBody, '',
    ].join('\n'));
    expect(buildBody({ kind: 'bug', targetBranch: '', body: internalBugBody }))
      .toMatch(/^类型: bug\n目标分支: ``\n\n## 现象/);
    expect(buildBody({ kind: 'bug', targetBranch: '', body: '', priority: 'P2' })).toBe([
      '类型: bug', '目标分支: ``', '优先级: P2', '',
      ...sectionsFor('bug', 'external').flatMap((title) => [`## ${title}`, '']),
    ].join('\n'));
  });

  it('rejects missing sections and placeholder content', () => {
    expect(missingSections({ kind: 'bug', description: '## 现象\nonly one' }))
      .toEqual(['复现步骤', '期望结果', '实际结果', '环境']);
    const placeholder = internalBugBody.replace('## 证据\ntrace', '## 证据\n待补充');
    expect(missingSections({ kind: 'bug', source: 'internal', description: placeholder })).toEqual(['证据']);
    expect(missingSections({
      kind: 'bug',
      source: 'internal',
      description: buildBody({ kind: 'bug', targetBranch: '', body: internalBugBody }),
    })).toEqual([]);
    expect(missingSections({
      kind: 'feature',
      source: 'internal',
      description: buildBody({ kind: 'feature', targetBranch: '' }),
    })).toEqual([
      '背景与目标', '现状', '期望行为', '验收标准', '不做的范围',
      '影响模块与约束', '依赖与风险', '验证要求', '交付要求',
    ]);
  });
});
