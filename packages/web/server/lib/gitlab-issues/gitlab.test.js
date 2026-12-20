import { describe, expect, it } from 'vitest';
import {
  BOT_NOTE_MARKER, DEFAULT_BRANCH_PREFIX, TemplateError, buildIssueBranch, createGitlabIssueApi,
  findAccountForUser, hashIssueBody, isBareBotMention, isBotNoteBody, isValidBranchPrefix, isValidGitRefName,
  matchReusableBranch,
  parseFeedbackCommand, parseIssueTemplate, resolveAccount, resolveProjectConfig, slugifyIssueTitle,
  withBotMarker,
} from './gitlab.js';

const issue = (description) => ({ description });

describe('GitLab issue template parsing', () => {
  it('reads bug and feature from the template line', () => {
    expect(parseIssueTemplate(issue('类型: bug\n目标分支: ``'))).toMatchObject({ kind: 'bug', targetBranch: '' });
    expect(parseIssueTemplate(issue('类型: feature\n目标分支: `release/2.8`'))).toMatchObject({ kind: 'feature', targetBranch: 'release/2.8' });
  });

  it('blocks a missing or unknown type', () => {
    expect(() => parseIssueTemplate(issue('no template'))).toThrow(TemplateError);
    expect(() => parseIssueTemplate(issue('类型: chore'))).toThrow(TemplateError);
    expect(() => parseIssueTemplate(issue('类型: bug\n目标分支: `bad branch`'))).toThrow(TemplateError);
  });

  it('treats a missing target line as the default branch and an empty backtick value as default', () => {
    expect(parseIssueTemplate(issue('类型: bug')).targetBranch).toBe('');
    expect(parseIssueTemplate(issue('类型: bug\n目标分支:')).targetBranch).toBe('');
  });

  it('parses the optional header fields, sections, acceptance, scope and review rules', () => {
    const description = [
      '类型: bug', '目标分支: main', '来源: internal', '优先级: p1', '影响模块: packages/ui, packages/web', '',
      '## 现象', 'login hangs', '',
      '## 复现步骤', '1. open login', '',
      '## 期望结果', 'the request returns', '',
      '## 验收标准', '- AC-1 login succeeds', '- AC-2 failure is shown', '',
      '## 实际结果', 'request hangs', '',
      '## 环境', 'web, main@abc123', '',
      '## 证据', 'log excerpt', '',
      '## 影响模块与范围', '- login flow', '',
      '## 不做的范围', '- no UI redesign', '',
      '## 验证要求', 'bun test', '',
      '## 交付要求', 'update docs', '',
      '## 审查要求', '- do not change API shape',
    ].join('\n');
    const parsed = parseIssueTemplate(issue(description));
    expect(parsed).toMatchObject({
      kind: 'bug',
      targetBranch: 'main',
      source: 'internal',
      priority: 'P1',
      impactModules: ['packages/ui', 'packages/web', 'login flow'],
      acceptanceCriteria: ['AC-1 login succeeds', 'AC-2 failure is shown'],
      outOfScope: '- no UI redesign',
      reviewRules: '- do not change API shape',
      missingSections: [],
    });
    expect(parsed.sections['现象']).toBe('login hangs');
  });

  it('reports missing sections per source and accepts a bare target branch', () => {
    const external = parseIssueTemplate(issue('类型: bug\n目标分支: release/2.8'));
    expect(external.targetBranch).toBe('release/2.8');
    expect(external.source).toBe('external');
    expect(external.priority).toBeNull();
    expect(external.missingSections).toEqual(['现象', '复现步骤', '期望结果', '实际结果', '环境']);

    const placeholder = parseIssueTemplate(issue([
      '类型: bug', '目标分支: ``', '',
      '## 现象', 'login hangs', '',
      '## 复现步骤', '待补充', '',
      '## 期望结果', 'returns', '',
      '## 实际结果', 'hangs', '',
      '## 环境', 'web',
    ].join('\n')));
    expect(placeholder.missingSections).toEqual(['复现步骤']);

    const internal = parseIssueTemplate(issue([
      '类型: bug', '目标分支: ``', '来源: internal', '',
      '## 现象', 'x', '## 复现步骤', 'x', '## 期望结果', 'x', '## 实际结果', 'x', '## 环境', 'x',
    ].join('\n')));
    expect(internal.missingSections).toContain('证据');
    expect(internal.missingSections).toContain('验收标准');
    expect(internal.missingSections).toContain('交付要求');
  });

  it('rejects an unknown source or priority', () => {
    expect(() => parseIssueTemplate(issue('类型: bug\n来源: robot'))).toThrow(TemplateError);
    expect(() => parseIssueTemplate(issue('类型: bug\n优先级: P9'))).toThrow(TemplateError);
  });
});

describe('GitLab issue body fingerprint', () => {
  it('is stable for the same body and changes with any edit', () => {
    expect(hashIssueBody('类型: bug')).toBe(hashIssueBody('类型: bug'));
    expect(hashIssueBody('类型: bug')).not.toBe(hashIssueBody('类型: bug '));
    expect(hashIssueBody(null)).toBe(hashIssueBody(''));
    expect(hashIssueBody('x')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('GitLab feedback command parsing', () => {
  it('accepts the mention command in both words, any case, with an optional colon body', () => {
    expect(parseFeedbackCommand('@bot 修复', 'bot')).toEqual({ text: null });
    expect(parseFeedbackCommand('@bot 修复: 样式塌了', 'bot')).toEqual({ text: '样式塌了' });
    expect(parseFeedbackCommand('@bot 修复：样式塌了', 'bot')).toEqual({ text: '样式塌了' });
    expect(parseFeedbackCommand('@bot FIX', 'bot')).toEqual({ text: null });
    expect(parseFeedbackCommand('@bot fix: crash on save', 'bot')).toEqual({ text: 'crash on save' });
    expect(parseFeedbackCommand('  @bot 修复  \nlater lines are body', 'bot')).toEqual({ text: 'later lines are body' });
  });

  it('keeps the whole comment after the command line as the feedback body', () => {
    expect(parseFeedbackCommand('@bot 修复:\n1. 登录页样式塌了\n2. 保存后不刷新', 'bot'))
      .toEqual({ text: '1. 登录页样式塌了\n2. 保存后不刷新' });
    expect(parseFeedbackCommand('@bot 修复: first line\r\nsecond line', 'bot'))
      .toEqual({ text: 'first line\nsecond line' });
    expect(parseFeedbackCommand('@bot 修复\n\n  trailing text  ', 'bot')).toEqual({ text: 'trailing text' });
  });

  it('refuses everything that is not the trigger', () => {
    expect(parseFeedbackCommand('@bot 进度如何', 'bot')).toBeNull();
    expect(parseFeedbackCommand('@otherbot 修复', 'bot')).toBeNull();
    expect(parseFeedbackCommand('修复', 'bot')).toBeNull();
    expect(parseFeedbackCommand('@BotFix 修复', 'bot')).toBeNull();
    expect(parseFeedbackCommand('@bot 修复一下', 'bot')).toBeNull();
    expect(parseFeedbackCommand('@bot 修复', '')).toBeNull();
  });

  it('recognises a bare mention for the usage reply', () => {
    expect(isBareBotMention('@bot 进度如何', 'bot')).toBe(true);
    expect(isBareBotMention('/cc @bot', 'bot')).toBe(true);
    expect(isBareBotMention('@otherbot', 'bot')).toBe(false);
    expect(isBareBotMention('no mention', 'bot')).toBe(false);
  });
});

describe('GitLab issue branch names', () => {
  it('slugifies ASCII titles and drops non-ASCII ones', () => {
    expect(slugifyIssueTitle('Fix Login Timeout!')).toBe('fix-login-timeout');
    expect(slugifyIssueTitle('修复登录超时')).toBe('');
    expect(buildIssueBranch(DEFAULT_BRANCH_PREFIX, 17, '修复登录超时')).toBe('openchamber/issue-17');
    expect(buildIssueBranch(DEFAULT_BRANCH_PREFIX, 17, 'Fix Login')).toBe('openchamber/issue-17-fix-login');
  });

  it('caps the slug at forty characters and trims hyphens', () => {
    expect(slugifyIssueTitle('---a very long title that goes well past the cap---'))
      .toBe('a-very-long-title-that-goes-well-past-th');
  });

  it('reuses a branch only under the configured prefix and issue number', () => {
    const branches = [
      { name: 'openchamber/issue-17-old-title' },
      { name: 'openchamber/issue-170-x' },
      { name: 'openchamber/x-issue-17' },
      { name: 'other/issue-17-x' },
    ];
    expect(matchReusableBranch(branches, 'openchamber/', 17)).toBe('openchamber/issue-17-old-title');
    expect(matchReusableBranch(branches, 'other/', 17)).toBe('other/issue-17-x');
    expect(matchReusableBranch([{ name: 'openchamber/x-issue-17' }], 'openchamber/', 17)).toBeNull();
    expect(matchReusableBranch([], 'openchamber/', 17)).toBeNull();
  });

  it('validates prefixes and ref names', () => {
    expect(isValidBranchPrefix('openchamber/')).toBe(true);
    expect(isValidBranchPrefix('team/bot/')).toBe(true);
    expect(isValidBranchPrefix('openchamber')).toBe(false);
    expect(isValidBranchPrefix('/bad/')).toBe(false);
    expect(isValidBranchPrefix('bad space/')).toBe(false);
    expect(isValidGitRefName('openchamber/issue-1-fix')).toBe(true);
    expect(isValidGitRefName('bad branch')).toBe(false);
    expect(isValidGitRefName('a..b')).toBe(false);
    expect(isValidGitRefName('-dash')).toBe(false);
    expect(isValidGitRefName('release/v1./x')).toBe(false);
    expect(isValidBranchPrefix('release/v1./')).toBe(false);
  });

  it('resolves disabled, incomplete, and default project configs', () => {
    expect(resolveProjectConfig({}).enabled).toBe(false);
    expect(resolveProjectConfig({}).enabledReason).toBe('off');
    expect(resolveProjectConfig({ autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: '' }).enabled).toBe(false);
    expect(resolveProjectConfig({ autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: '' }).enabledReason).toBe('missing-bot');
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
    })).toEqual({
      enabled: true, enabledReason: null, botAccountId: 'acc-1', prefix: 'openchamber/', timeoutMinutes: 30,
      reviewModel: '', reviewVariant: '', reviewAgent: '',
      secondReview: true, autoCloseNotAnIssue: true, verifyCommand: '',
      reviewRules: '',
      sensitivePaths: [
        '**/auth/**', '**/security/**', '**/migrations/**', '**/package.json',
        '**/bun.lock', '**/pnpm-lock.yaml', '**/package-lock.json',
        '**/.github/**', '**/.gitlab-ci.yml', '**/Dockerfile',
      ],
      thresholds: { simpleMaxFiles: 3, simpleMaxLines: 60, complexMinFiles: 10, complexMinLines: 300 },
      reviewParallel: true, reviewLegacy: false, diffReport: true,
    });
    // The diff report page is opt-out: only an explicit false turns it off.
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueDiffReport: false,
    }).diffReport).toBe(false);
    // Both gates are opt-out: only an explicit false turns them off.
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueSecondReview: false, gitlabIssueAutoCloseNotAnIssue: false,
      gitlabIssueVerifyCommand: '  bun run check  ', gitlabIssueReviewAgent: ' review-changes ',
    })).toMatchObject({
      secondReview: false, autoCloseNotAnIssue: false,
      verifyCommand: 'bun run check', reviewAgent: 'review-changes',
    });
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueBranchPrefix: 'bad prefix/', gitlabIssueTimeoutMinutes: 0,
    }).enabled).toBe(false);
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueBranchPrefix: 'bad prefix/',
    }).enabledReason).toBe('invalid-prefix');
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueTimeoutMinutes: '30',
    }).enabled).toBe(false);
    expect(resolveProjectConfig({
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'acc-1',
      gitlabIssueTimeoutMinutes: '30',
    }).enabledReason).toBe('invalid-timeout');
  });
});

const paged = (data) => async () => ({ data, paginationInfo: { next: null } });

const apiFixture = () => {
  const client = {
    Users: { showCurrentUser: async () => ({ id: 9, username: 'bot', name: 'Bot', email: 'bot@example.com' }) },
    Projects: { show: async (id) => ({ id, default_branch: 'main' }) },
    Issues: {
      all: paged([{ iid: 17, labels: [{ name: 'ai-ready' }] }]),
      show: async () => ({ iid: 17, state: 'opened', labels: [{ name: 'ai-ready' }] }),
      edit: async () => ({ ok: true }),
    },
    IssueNotes: {
      all: paged([{ id: 30, body: '/ai-approve', created_at: '2026-11-12T10:00:00Z', author: { id: 7 } }]),
      create: async () => ({ id: 31 }),
    },
    IssueLabelEvents: {
      all: paged([{ label: { name: 'ai-ready' }, action: 'add', user: { id: 7 }, created_at: '2026-11-12T09:00:00Z' }]),
    },
    ProjectMembers: { all: paged([{ id: 7, access_level: 30 }]) },
    Branches: {
      all: paged([{ name: 'openchamber/issue-17-old' }]),
      show: async () => ({ name: 'main' }),
    },
    MergeRequests: {
      all: paged([{ iid: 5, state: 'opened', web_url: 'https://gitlab.example.com/mr/5' }]),
      create: async () => ({ iid: 5, web_url: 'https://gitlab.example.com/mr/5' }),
      show: async () => ({ iid: 5, state: 'opened' }),
    },
  };
  return { client, api: createGitlabIssueApi({ client }) };
};

describe('GitLab issue API service', () => {
  it('posts notes and edits labels through GitBeaker argument shapes', async () => {
    const { client, api } = apiFixture();
    const created = [];
    client.IssueNotes.create = async (...args) => { created.push(args); return { id: 31 }; };
    const edited = [];
    client.Issues.edit = async (...args) => { edited.push(args); };

    await expect(api.postNote(42, 17, 'claimed')).resolves.toBe(31);
    await api.addLabels(42, 17, ['ai-working']);
    await api.removeLabels(42, 17, ['ai-ready']);

    expect(created).toEqual([[42, 17, 'claimed']]);
    // Labels are written as the computed full set, never as add/remove deltas:
    // one argument shape for every GitLab version the automation serves.
    expect(edited).toEqual([
      [42, 17, { labels: 'ai-ready,ai-working' }],
      [42, 17, { labels: '' }],
    ]);
  });

  it('uploads the diff report through the project upload endpoint and returns its project path', async () => {
    const { client, api } = apiFixture();
    const calls = [];
    client.Projects.uploadForReference = async (...args) => {
      calls.push(args);
      return {
        alt: 'diff-report.html',
        url: '/uploads/abc/diff-report.html',
        full_path: '/team/repo/uploads/abc/diff-report.html',
        markdown: '[diff-report.html](/team/repo/uploads/abc/diff-report.html)',
      };
    };

    await expect(api.uploadProjectFile(42, 'diff-report.html', Buffer.from('<html></html>'))).resolves.toEqual({
      url: '/team/repo/uploads/abc/diff-report.html',
      markdown: '[diff-report.html](/team/repo/uploads/abc/diff-report.html)',
      alt: 'diff-report.html',
    });
    // uploadForReference belongs to Projects, not to ProjectMarkdownUploads.
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(42);
    expect(calls[0][1]).toMatchObject({ filename: 'diff-report.html' });
    expect(calls[0][1].content).toBeInstanceOf(Blob);
  });

  it('reads the newest ai-ready add event whoever added it, and the triggerer access level', async () => {
    const { client, api } = apiFixture();
    client.IssueLabelEvents.all = paged([
      { label: { name: 'ai-ready' }, action: 'add', user: { id: 7 }, created_at: '2026-11-12T09:00:00Z' },
      { label: { name: 'ai-ready' }, action: 'remove', user: { id: 7 }, created_at: '2026-11-12T11:00:00Z' },
      { label: { name: 'ai-ready' }, action: 'add', user: { id: 9 }, created_at: '2026-11-12T10:00:00Z' },
    ]);
    client.ProjectMembers.all = paged([{ id: 9, access_level: 30 }]);
    await expect(api.latestTriggerer(42, 17)).resolves.toEqual({ userId: 9 });
    await expect(api.accessLevelOf(42, 9)).resolves.toBe(30);
  });

  it('reads the newest explicit command after the phase started, ignoring marked notes', async () => {
    const { client, api } = apiFixture();
    // A note by the bot user is a command when it is not the automation's
    // own: the intranet bot account is often the triggerer's own account.
    client.IssueNotes.all = paged([
      { id: 21, body: '/ai-approve', created_at: '2026-11-12T09:00:00Z', author: { id: 7 } },
      { id: 22, body: 'ordinary comment', created_at: '2026-11-12T10:00:00Z', author: { id: 7 } },
      { id: 23, body: '/ai-reject', created_at: '2026-11-12T10:30:00Z', author: { id: 7 } },
      { id: 24, body: '/ai-approve', created_at: '2026-11-12T11:00:00Z', author: { id: 9 } },
      { id: 25, body: `${BOT_NOTE_MARKER}\n/ai-approve`, created_at: '2026-11-12T11:30:00Z', author: { id: 9 } },
    ]);
    await expect(api.latestCommand(42, 17, {
      sinceIso: '2026-11-12T10:00:00Z',
      commands: ['/ai-approve', '/ai-reject'],
    })).resolves.toEqual({ command: '/ai-approve', userId: 9, noteId: 24 });
  });

  it('ignores the newest command when its author is below Developer', async () => {
    const { client, api } = apiFixture();
    client.ProjectMembers.all = paged([{ id: 7, access_level: 30 }, { id: 8, access_level: 20 }]);
    client.IssueNotes.all = paged([
      { id: 40, body: '/ai-approve', created_at: '2026-11-12T10:00:00Z', author: { id: 7 } },
      { id: 41, body: '/ai-reject', created_at: '2026-11-12T10:30:00Z', author: { id: 8 } },
    ]);
    await expect(api.latestCommand(42, 17, {
      sinceIso: '2026-11-12T09:00:00Z',
      commands: ['/ai-approve', '/ai-reject'],
      minAccessLevel: 30,
    })).resolves.toEqual({ command: '/ai-approve', userId: 7, noteId: 40 });
  });

  it('adopts an existing open merge request for the branch', async () => {
    const { api } = apiFixture();
    await expect(api.listOpenMergeRequests(42, 'openchamber/issue-17-x'))
      .resolves.toEqual([{ iid: 5, state: 'opened', web_url: 'https://gitlab.example.com/mr/5' }]);
  });

  it('scans at most three pages of open issues per call', async () => {
    const { client, api } = apiFixture();
    const pages = [];
    client.Issues.all = async ({ page }) => {
      pages.push(page);
      return {
        data: [{ iid: page, labels: [{ name: 'ai-ready' }] }],
        paginationInfo: { next: page + 1 },
      };
    };
    await expect(api.listOpenIssues(42)).resolves.toHaveLength(3);
    expect(pages).toEqual([1, 2, 3]);
  });
});

describe('GitLab account resolution', () => {
  const accounts = [{
    credentialId: 'acc-1', credentialRevision: 1, providerUserId: 'https://gitlab.example.com#7',
    token: 't', source: 'pat', status: 'valid',
    user: { id: 7, login: 'sam', name: 'Sam', email: 'sam@example.com' },
  }];
  const authStore = {
    readAccount: async (origin, id) => (origin === 'https://gitlab.example.com' && id === 'acc-1' ? accounts[0] : null),
    listAccounts: async (origin) => (origin === 'https://gitlab.example.com' ? accounts : []),
  };

  it('resolves by account id on the same origin only', async () => {
    await expect(resolveAccount(authStore, 'https://gitlab.example.com', 'acc-1'))
      .resolves.toMatchObject({ credentialId: 'acc-1' });
    await expect(resolveAccount(authStore, 'https://other.example.com', 'acc-1')).resolves.toBeNull();
  });

  it('finds an account for a GitLab user on the same origin only', async () => {
    await expect(findAccountForUser(authStore, 'https://gitlab.example.com', 7))
      .resolves.toMatchObject({ credentialId: 'acc-1' });
    await expect(findAccountForUser(authStore, 'https://gitlab.example.com', 8)).resolves.toBeNull();
    await expect(findAccountForUser(authStore, 'https://other.example.com', 7)).resolves.toBeNull();
  });
});

describe('GitLab issue label edits', () => {
  // GitLab 12.7 refuses add_labels/remove_labels with a 400, so the bot has to
  // send the whole set. The fake records the body the update would carry.
  const fakeClient = (labels) => {
    const edits = [];
    return {
      edits,
      Issues: {
        show: async () => ({ labels }),
        edit: async (projectId, iid, body) => {
          edits.push({ projectId, iid, body });
          return body;
        },
      },
    };
  };

  it('sends the union because an older instance rejects add_labels', async () => {
    const client = fakeClient([{ name: 'ai-ready' }, 'triage']);
    const api = createGitlabIssueApi({ client });

    await api.addLabels(2, 1, ['ai-working']);

    expect(client.edits).toEqual([{ projectId: 2, iid: 1, body: { labels: 'ai-ready,triage,ai-working' } }]);
  });

  it('keeps the other labels when one is removed', async () => {
    const client = fakeClient([{ name: 'ai-ready' }, { name: 'ai-working' }]);
    const api = createGitlabIssueApi({ client });

    await api.removeLabels(2, 1, ['ai-working', 'ai-review']);

    expect(client.edits).toEqual([{ projectId: 2, iid: 1, body: { labels: 'ai-ready' } }]);
  });
});
