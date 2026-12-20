/**
 * End-to-end shape with the real `createGitlabIssueApi` adapter over a fake
 * GitBeaker client. The 12.7 diff fallback lives in the shared GitLab module
 * and is covered by `../gitlab/resources.test.js`.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGitlabIssueDispatcher } from './dispatcher.js';
import { createGitlabIssueApi } from './gitlab.js';
import { createGitlabIssueLedger } from './ledger.js';

const INSTANCE = 'https://gitlab.example.com';
const NOW = Date.parse('2026-11-12T10:00:00.000Z');
const BUG_DESCRIPTION = "类型: bug\n目标分支: ``\n\n## 现象\nlogin hangs\n\n## 复现步骤\n1. open login\n\n## 期望结果\nthe request times out\n\n## 实际结果\nrequest hangs\n\n## 环境\nmain@abc123";
const FEATURE_DESCRIPTION = "类型: feature\n目标分支: ``\n\n## 背景\nneed login\n\n## 期望行为\nlogin keeps session\n\n## 验收标准\n- the request times out\n\n## 不做的范围\n- no redesign";
const dirs = [];

const paged = (data) => async () => ({ data, paginationInfo: { next: null } });

const evidenceJson = '```json\n{"rootCause":"missing timeout","changes":"added timeout","verification":[{"command":"bun test","result":"pass"}],"risks":"none"}\n```';
const triageValidJson = '```json\n{"verdict":"valid","summary":"the timeout is unbounded","acceptance":["the request times out"]}\n```';
const triageNotAnIssueJson = '```json\n{"verdict":"not-an-issue","summary":"by design","evidence":"src/login.js:40 returns early"}\n```';
const testerImpactJson = '"affectedFeatures":[{"feature":"login flow","impact":"direct / high","change":"login keeps the session","verify":"login then reload"}],"regressionScope":"logout and token refresh","testScenarios":[{"scenario":"login then reload","steps":"submit a valid account and reload","expected":"still logged in","data":"test account"}]';
const reviewApproveJson = `\`\`\`json\n{"verdict":"approve","summary":"fix matches the report","findings":[],"impact":{"modules":"login","business":"login works","compatibility":"none","rollback":"revert the branch","testScope":"login flow",${testerImpactJson}}}\n\`\`\``;
const recheckApproveJson = '```json\n{"verdict":"approve","summary":"the fix stands on its own","findings":[]}\n```';
const axisApproveJson = `\`\`\`json\n{"verdict":"approve","summary":"both axes pass","findings":[],"acceptance":[{"criterion":"the request times out","status":"met","evidence":"login.test.js:40"}],"ruleConflicts":[],"impact":{"modules":"login","business":"login works","compatibility":"none","rollback":"revert the branch","testScope":"login flow",${testerImpactJson}}}\n\`\`\``;
const planJson = '```json\n{"files":["src/login.js"],"dataFlow":"add timeout","verification":"bun test","risks":"none","outOfScope":"no ui"}\n```';

async function createFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-integration-'));
  dirs.push(dir);

  const state = {
    issue: {
      iid: 17,
      title: 'Fix login',
      description: BUG_DESCRIPTION,
      state: 'opened',
      labels: ['ai-ready'],
    },
    notes: [],
    members: [{ id: 7, access_level: 30 }],
    branches: [{ name: 'main' }],
    mrs: [],
    listIssueOptions: [],
    sessionId: null,
    messages: [],
    calls: { createMr: null, pushes: [], identity: null, sessionCreates: 0 },
  };

  const issueView = () => ({ ...state.issue, labels: [...state.issue.labels] });

  const makeClient = (user) => ({
    Users: { showCurrentUser: async () => user },
    Projects: { show: async () => ({ id: 42, default_branch: 'main' }) },
    Issues: {
      all: async (options) => {
        state.listIssueOptions.push(options);
        return { data: [issueView()], paginationInfo: { next: null } };
      },
      show: async () => issueView(),
      edit: async (_projectId, _iid, options) => {
        // The adapter writes the computed full label set, never deltas.
        if (options.labels !== undefined) {
          state.issue.labels = options.labels.split(',').map((name) => name.trim()).filter(Boolean);
        }
        if (options.stateEvent === 'close') state.issue.state = 'closed';
      },
    },
    IssueNotes: {
      all: async () => ({ data: state.notes, paginationInfo: { next: null } }),
      create: async (_projectId, _iid, body) => {
        const id = state.notes.length + 100;
        state.notes.push({ id, body, created_at: new Date(NOW).toISOString(), author: { id: 9 } });
        return { id };
      },
    },
    IssueLabelEvents: {
      all: paged([{
        label: { name: 'ai-ready' }, action: 'add', user: { id: 7 }, created_at: '2026-11-12T09:00:00Z',
      }]),
    },
    ProjectMembers: { all: paged(state.members) },
    Branches: {
      all: async () => ({ data: state.branches, paginationInfo: { next: null } }),
      show: async () => ({ name: 'main' }),
    },
    MergeRequests: {
      all: paged([]),
      create: async (...args) => {
        state.calls.createMr = args;
        const mr = { iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` };
        state.mrs.push(mr);
        return mr;
      },
      show: async () => state.mrs[0],
    },
  });

  const botClient = makeClient({ id: 9, username: 'bot', email: 'bot@example.com' });
  const actorClient = makeClient({ id: 7, username: 'sam', name: 'Sam', email: 'sam@example.com' });

  const ledger = createGitlabIssueLedger({ filePath: path.join(dir, 'runs.json'), now: () => NOW });
  const workspace = {
    fetchBranch: vi.fn(async () => ({})),
    localBranchExists: vi.fn(async () => false),
    createWorktreeFor: vi.fn(async () => ({ path: 'D:/wt/17' })),
    configureIdentity: vi.fn(async (input) => { state.calls.identity = input; }),
    commitCountSince: vi.fn(async () => 1),
    hasDiffSince: vi.fn(async () => true),
    diffSince: vi.fn(async () => ''),
    describeChanges: vi.fn(async () => ({
      baseRef: 'origin/main',
      files: [{ path: 'src/a.ts', status: 'modified', added: 1, removed: 0 }],
      commits: [{ sha: 'abc123', subject: 'fix: keep the token' }],
      capturedAt: new Date(NOW).toISOString(),
    })),
    pushBranch: vi.fn(async ({ branch }) => {
      state.calls.pushes.push(branch);
      return { branch, sha: 'abc123' };
    }),
    removeWorktreeSafely: vi.fn(async () => ({ removed: true, dirty: false })),
    // The review gate binds the approval to the commit HEAD points at.
    run: vi.fn(async (args) => (args[0] === 'rev-parse' && args[1] === 'HEAD'
      ? { code: 0, stdout: 'abc123', stderr: '' }
      : { code: 0, stdout: '', stderr: '' })),
  };

  const client = {
    session: {
      active: async () => ({
        data: state.messages.length ? {} : { [state.sessionId]: { type: 'running' } },
      }),
      create: async () => {
        state.calls.sessionCreates += 1;
        state.sessionId = `ses_${state.calls.sessionCreates}`;
        return { data: { id: state.sessionId } };
      },
      prompt: async () => {},
      interrupt: async () => {},
      get: async ({ sessionID }) => ({ id: sessionID }),
    },
    message: { list: async () => ({ data: state.messages }) },
  };

  const accounts = {
    'bot-acc': {
      credentialId: 'bot-acc', credentialRevision: 1, status: 'valid', source: 'pat',
      token: 'b', providerUserId: `${INSTANCE}#9`, user: { id: 9, login: 'bot' }, role: 'bot',
    },
    'actor-acc': {
      credentialId: 'actor-acc', credentialRevision: 1, status: 'valid', source: 'pat',
      token: 'a', providerUserId: `${INSTANCE}#7`,
      user: { id: 7, login: 'sam', name: 'Sam', email: 'sam@example.com' }, role: 'actor',
    },
  };

  const dispatcher = createGitlabIssueDispatcher({
    listProjects: async () => [{
      id: 'proj-1', path: 'D:/repo',
      autoDispatchGitlabIssues: true, gitlabIssueBotAccountId: 'bot-acc',
    }],
    authStore: {
      readAccount: async (origin, id) => {
        if (origin !== INSTANCE) return null;
        return accounts[id] ?? null;
      },
      listAccounts: async (origin) => (origin === INSTANCE ? Object.values(accounts) : []),
    },
    bindingService: {
      get: async () => ({
        binding: {
          repositoryId: 'repo-1',
          revision: 1,
          state: 'bound',
          configRevision: 'cfg-1',
          providers: [{
            provider: 'gitlab',
            instance: INSTANCE,
            accountId: 'bot-acc',
            primaryRemote: 'origin',
            readiness: 'ready',
            endpoint: { displayUrl: `${INSTANCE}/team/repo.git`, fingerprint: 'fp-1' },
          }],
          remotes: [],
        },
        repository: {
          remotes: [{ name: 'origin', fetch: { displayUrl: `${INSTANCE}/team/repo.git` } }],
        },
      }),
    },
    apiFactory: ({ account }) => createGitlabIssueApi({
      client: account.role === 'actor' ? actorClient : botClient,
    }),
    workspace,
    clientFactory: () => client,
    credentialResolver: {
      resolve: async () => ({
        username: 'oauth2', password: 'secret',
        allowedEndpoint: { protocol: 'https', host: 'gitlab.example.com', path: 'team/repo' },
      }),
    },
    createHttpsCredentialReference: () => 'ocgit:v2:https:gitlab:ref',
    ledger,
    // The note is covered by record.test.js and the dispatcher tests; this
    // fixture uses a fake checkout path, so keep the real writer off disk.
    writeRecord: vi.fn(async () => ({ path: 'D:/repo/.openchamber/issue-records/team/repo/issue-17.md', written: true })),
    logger: { info() {}, warn() {} },
    now: () => NOW,
    issueScanEveryTicks: 1,
    tickIntervalMs: 3_600_000,
    startupDelayMs: 3_600_000,
  });

  return { dispatcher, ledger, state };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('GitLab issue automation integration', () => {
  it('turns a labeled bug issue into a merge request through the real adapter', async () => {
    const { dispatcher, ledger, state } = await createFixture();
    await dispatcher.tick();
    expect(state.listIssueOptions[0]).toMatchObject({ labels: 'ai-ready', state: 'opened' });

    await dispatcher.tick();
    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.identity).toEqual({
      cwd: 'D:/wt/17', name: 'Sam', email: 'sam@example.com',
    });

    // The triage session decides the report is real before any fix is written.
    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: triageValidJson }],
      time: { completed: NOW + 500 },
    }];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('implementing');
    expect(state.notes.some((note) => note.body.includes('### 判定：问题成立'))).toBe(true);

    // The verdict opens the fix session on the tick after it is read.
    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(2);

    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: evidenceJson }],
      time: { completed: NOW + 1000 },
    }];
    // The implementation ends into the review gate: a review session opens on
    // its own tick, and the push only happens after its verdict.
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('reviewing');

    await dispatcher.tick();
    // A standard tier opens the two review axes.
    expect(state.calls.sessionCreates).toBe(4);

    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: axisApproveJson }],
      time: { completed: NOW + 2000 },
    }];
    await dispatcher.tick();
    // Both axes approved, so a standard tier opens the diff report stage; this
    // worktree has no report file, so the stage degrades instead of blocking.
    expect((await ledger.list())[0].phase).toBe('reporting');

    // One tick opens the report session, the next one reads its outcome.
    await dispatcher.tick();
    await dispatcher.tick();
    const reported = (await ledger.list())[0];
    expect(reported.phase).toBe('verifying');
    expect(reported.diffReportError).toBeTruthy();

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.phase).toBe('mr-open');
    expect(state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
    expect(state.calls.createMr).toEqual([
      42,
      'openchamber/issue-17-fix-login',
      'main',
      'Fix login (#17)',
      { description: expect.stringContaining('Closes #17') },
    ]);
    expect(state.notes.some((note) => note.body.includes('### 实现结果'))).toBe(true);
  });

  it('takes a feature issue through plan approval into a merge request', async () => {
    const { dispatcher, ledger, state } = await createFixture();
    state.issue.description = FEATURE_DESCRIPTION;

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('triaging');

    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: triageValidJson }],
      time: { completed: NOW + 500 },
    }];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('planning');

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(2);
    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: planJson }],
      time: { completed: NOW + 1000 },
    }];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('waiting-approval');
    expect(state.notes.some((note) => note.body.includes('### 方案'))).toBe(true);

    state.notes.push({
      id: 500, body: '/ai-approve', created_at: new Date(NOW + 2000).toISOString(), author: { id: 7 },
    });
    await dispatcher.tick();
    // Approval settles the scope, so the run goes straight to the fix session.
    expect((await ledger.list())[0].phase).toBe('implementing');

    state.messages = [];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('implementing');
    expect(state.calls.sessionCreates).toBe(3);

    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: evidenceJson }],
      time: { completed: NOW + 3000 },
    }];
    // Same gate as the bug path: implement ends into a review session, whose
    // approve verdict is what lets the push happen.
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('reviewing');

    await dispatcher.tick();
    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: axisApproveJson }],
      time: { completed: NOW + 4000 },
    }];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('reporting');
    await dispatcher.tick();
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('verifying');

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.phase).toBe('mr-open');
    expect(state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
    expect(state.calls.createMr).not.toBeNull();
  });

  it('closes an issue the code contradicts, through the real adapter', async () => {
    const { dispatcher, ledger, state } = await createFixture();

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('triaging');

    state.messages = [{
      type: 'assistant',
      content: [{ type: 'text', text: triageNotAnIssueJson }],
      time: { completed: NOW + 500 },
    }];
    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'done', outcome: 'not-an-issue', triageVerdict: 'not-an-issue',
    });
    // The adapter closes through `Issues.edit`, and the label set it writes
    // drops the working labels while adding ai-done.
    expect(state.issue.state).toBe('closed');
    expect(state.issue.labels).toContain('ai-done');
    expect(state.issue.labels).not.toContain('ai-working');
    expect(state.calls.pushes).toEqual([]);
    expect(state.calls.createMr).toBeNull();
    expect(state.notes.some((note) => note.body.includes('src/login.js:40'))).toBe(true);
  });
});
