import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGitlabIssueDispatcher } from './dispatcher.js';
import { hashIssueBody, isBotNoteBody } from './gitlab.js';
import { createGitlabIssueLedger, ledgerKey } from './ledger.js';
import { buildMrDescription } from './mr-description.js';

const INSTANCE = 'https://gitlab.example.com';
const NOW = Date.parse('2026-11-12T10:00:00.000Z');
const BUG_DESCRIPTION = "类型: bug\n目标分支: ``\n\n## 现象\nlogin hangs\n\n## 复现步骤\n1. open login\n\n## 期望结果\nthe request times out\n\n## 实际结果\nrequest hangs\n\n## 环境\nmain@abc123";
const FEATURE_DESCRIPTION = "类型: feature\n目标分支: ``\n\n## 背景\nneed login\n\n## 期望行为\nlogin keeps session\n\n## 验收标准\n- the request times out\n\n## 不做的范围\n- no redesign";
const dirs = [];

const issue = (overrides = {}) => ({
  iid: 17,
  title: 'Fix login',
  description: BUG_DESCRIPTION,
  state: 'opened',
  labels: ['ai-ready'],
  ...overrides,
});

const runEntry = (overrides = {}) => ({
  origin: INSTANCE,
  projectId: 42,
  iid: 17,
  kind: 'bug',
  phase: 'claimed',
  targetBranch: 'main',
  branch: 'openchamber/issue-17-fix-login',
  actorUserId: 7,
  actorAccountId: 'actor-acc',
  sessionId: null,
  worktreePath: null,
  mrIid: null,
  attempts: 1,
  leaseUntil: null,
  since: new Date(NOW).toISOString(),
  updatedAt: new Date(NOW).toISOString(),
  lastError: null,
  blockedReason: null,
  approvalNoteId: null,
  planNoteId: null,
  evidenceNoteId: null,
  evidence: null,
  feedbackRounds: 0,
  lastFeedbackActor: null,
  feedbackItems: null,
  noteWatermarks: null,
  ...overrides,
});

const message = (text, completed = NOW + 1000) => ({
  type: 'assistant',
  content: [{ type: 'text', text }],
  time: { completed },
});

const evidenceJson = '```json\n{"rootCause":"timeout missing","changes":"added timeout","verification":[{"command":"bun test","result":"pass"}],"risks":"none"}\n```';
const triageValidJson = '```json\n{"verdict":"valid","summary":"the timeout is unbounded","acceptance":["the request times out"]}\n```';
const triageNotAnIssueJson = '```json\n{"verdict":"not-an-issue","summary":"by design","evidence":"src/login.js:40 returns early"}\n```';
const triageInsufficientJson = '```json\n{"verdict":"insufficient-info","summary":"nothing to check","missing":"reproduction steps"}\n```';
const planJson = '```json\n{"files":["src/login.js"],"dataFlow":"add timeout","verification":"bun test","risks":"none","outOfScope":"no ui"}\n```';
const testerImpactJson = '"affectedFeatures":[{"feature":"login flow","impact":"direct / high","change":"login keeps the session","verify":"login then reload"}],"regressionScope":"logout and token refresh","testScenarios":[{"scenario":"login then reload","steps":"submit a valid account and reload","expected":"still logged in","data":"test account"}]';
const reviewApproveJson = `\`\`\`json\n{"verdict":"approve","summary":"fix matches the report","findings":[],"impact":{"modules":"login","business":"login works","compatibility":"none","rollback":"revert the branch","testScope":"login flow",${testerImpactJson}}}\n\`\`\``;
const recheckApproveJson = '```json\n{"verdict":"approve","summary":"the fix stands on its own","findings":[]}\n```';
// One answer both axes can parse: the requirements parser reads acceptance and
// ignores the quality fields, and the quality parser does the reverse.
const axisApproveJson = `\`\`\`json\n{"verdict":"approve","summary":"both axes pass","findings":[],"acceptance":[{"criterion":"the request times out","status":"met","evidence":"login.test.js:40"}],"ruleConflicts":[],"impact":{"modules":"login","business":"login works","compatibility":"none","rollback":"revert the branch","testScope":"login flow",${testerImpactJson}}}\n\`\`\``;
// The simple tier answers both axes in one json block.
const bothApproveJson = `\`\`\`json\n${JSON.stringify({
  requirements: {
    verdict: 'approve', summary: 'requirements pass', findings: [],
    acceptance: [{ criterion: 'the request times out', status: 'met', evidence: 'login.test.js:40' }],
  },
  quality: {
    verdict: 'approve', summary: 'quality passes', findings: [], ruleConflicts: [],
    impact: {
      modules: 'login', business: 'login works', compatibility: 'none',
      rollback: 'revert the branch', testScope: 'login flow',
      affectedFeatures: [{
        feature: 'login flow', impact: 'direct / high',
        change: 'login keeps the session', verify: 'login then reload',
      }],
      regressionScope: 'logout and token refresh',
      testScenarios: [{
        scenario: 'login then reload', steps: 'submit a valid account and reload',
        expected: 'still logged in', data: 'test account',
      }],
    },
  },
})}\n\`\`\``;
const recheckChangesJson = '```json\n{"verdict":"request-changes","summary":"the recheck disagrees","findings":[{"file":"src/login.js","line":12,"severity":"blocker","note":"no upper bound"}]}\n```';
const reviewChangesJson = '```json\n{"verdict":"request-changes","summary":"timeout is not bounded","findings":[{"file":"src/login.js","line":12,"severity":"blocker","note":"no upper bound"}]}\n```';
const evidence = {
  rootCause: 'x', changes: 'y', verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
};

async function harness({
  issueOverrides = {}, accounts: accountOverrides = {}, members, primaryRemote = 'origin',
  resolveWorktreeSetup, worktreeSetupState, projectOverrides = {}, writeRecord, artifactsDirectory,
  remoteUrl = `${INSTANCE}/team/repo.git`, bindingRemotes = [], resolveSshCommand,
} = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-dispatch-'));
  dirs.push(dir);
  await fs.mkdir(path.join(dir, '.git', 'info'), { recursive: true });
  const ledger = createGitlabIssueLedger({ filePath: path.join(dir, 'runs.json'), now: () => NOW });

  const accounts = {
    'bot-acc': {
      credentialId: 'bot-acc', credentialRevision: 1, status: 'valid', source: 'pat', token: 'b',
      providerUserId: `${INSTANCE}#9`, user: { id: 9, login: 'bot', name: 'Bot' }, role: 'bot',
    },
    'actor-acc': {
      credentialId: 'actor-acc', credentialRevision: 1, status: 'valid', source: 'pat', token: 'a',
      providerUserId: `${INSTANCE}#7`,
      user: { id: 7, login: 'sam', name: 'Sam', email: 'sam@example.com' }, role: 'actor',
    },
    'taker-acc': {
      credentialId: 'taker-acc', credentialRevision: 1, status: 'valid', source: 'pat', token: 't',
      providerUserId: `${INSTANCE}#8`,
      user: { id: 8, login: 'lee', name: 'Lee', email: 'lee@example.com' }, role: 'actor',
    },
    ...accountOverrides,
  };

  const state = {
    issue: issue(issueOverrides),
    notes: [],
    mrNotes: [],
    users: { bot: { id: 9, username: 'bot', email: 'bot@example.com' }, actor: { id: 7, username: 'sam', name: 'Sam', email: 'sam@example.com' } },
    members: members ?? [{ id: 7, access_level: 30 }],
    branches: [{ name: 'main' }],
    mrs: [],
    sessionId: null,
    sessionGone: false,
    activeFails: false,
    idle: true,
    unauthorized: false,
    labelEventsFail: false,
    closeFails: false,
    uploadFails: false,
    messages: [],
    commits: 1,
    hasDiff: true,
    worktreeDirty: false,
    changeSummary: null,
    calls: {
      labels: [], prompts: [], interrupts: [], pushes: [], uploads: [], sessionCreates: 0,
      sessionCreate: null, createMr: null,
      closes: 0, mrUpdates: 0,
    },
  };

  const issueView = () => ({
    ...state.issue,
    labels: state.issue.labels.map((name) => ({ name })),
  });

  const apiFor = ({ account }) => {
    const role = account?.role === 'actor' ? 'actor' : 'bot';
    return {
      currentUser: async () => state.users[role],
      getProject: async () => {
        if (state.unauthorized) {
          const error = new Error('unauthorized');
          error.status = 401;
          throw error;
        }
        return { id: 42, default_branch: 'main' };
      },
      listOpenIssues: async () => [issueView()],
      getIssue: async () => issueView(),
      listNotes: async () => state.notes,
      postNote: async (_projectId, _iid, body) => {
        const id = state.notes.length + 100;
        state.notes.push({ id, body, created_at: new Date(NOW).toISOString(), author: { id: 9 } });
        return id;
      },
      listMergeRequestNotes: async () => state.mrNotes,
      postMergeRequestNote: async (_projectId, _iid, body) => {
        const id = state.mrNotes.length + 300;
        state.mrNotes.push({ id, body, created_at: new Date(NOW).toISOString(), author: { id: 9 } });
        return id;
      },
      listLabelEvents: async () => [{
        label: { name: 'ai-ready' }, action: 'add', user: { id: 7 }, created_at: '2026-11-12T09:00:00Z',
      }],
      listMembers: async () => state.members,
      accessLevelOf: async (_projectId, userId) => state.members.find((entry) => entry.id === userId)?.access_level ?? 0,
      latestTriggerer: async () => {
        if (state.labelEventsFail) throw new Error('resource label events are not available');
        return { userId: 7 };
      },
      latestCommand: async (_projectId, _iid, { sinceIso, commands }) => {
        const since = Date.parse(sinceIso ?? 0) || 0;
        const matches = state.notes.filter((note) => !isBotNoteBody(note.body)
          && (Date.parse(note.created_at) || 0) >= since
          && commands.includes(String(note.body).trim().split('\n')[0].trim()));
        const newest = matches.sort((left, right) => right.id - left.id)[0];
        return newest
          ? { command: String(newest.body).trim().split('\n')[0].trim(), userId: newest.author.id, noteId: newest.id }
          : null;
      },
      addLabels: async (_projectId, _iid, labels) => {
        state.calls.labels.push(['add', labels]);
        for (const label of labels) if (!state.issue.labels.includes(label)) state.issue.labels.push(label);
      },
      removeLabels: async (_projectId, _iid, labels) => {
        state.calls.labels.push(['remove', labels]);
        state.issue.labels = state.issue.labels.filter((label) => !labels.includes(label));
      },
      closeIssue: async () => {
        if (state.closeFails) {
          const error = new Error('403 Forbidden');
          error.response = { status: 403 };
          throw error;
        }
        state.calls.closes += 1;
        state.issue.state = 'closed';
      },
      listBranches: async () => state.branches,
      showBranch: async () => ({ name: 'main' }),
      listOpenMergeRequests: async () => state.mrs.filter((mr) => mr.state === 'opened'),
      listBranchMergeRequests: async () => state.mrs,
      updateMergeRequest: async (_projectId, iid, options) => {
        state.calls.mrUpdates += 1;
        const mr = state.mrs.find((entry) => entry.iid === iid);
        if (mr) mr.description = options.description;
        return mr ?? {};
      },
      createMergeRequest: async (...args) => {
        state.calls.createMr = args;
        const mr = { iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` };
        state.mrs.push(mr);
        return mr;
      },
      getMergeRequest: async () => state.mrs[0],
      uploadProjectFile: async (_projectId, filename, content) => {
        if (state.uploadFails) throw new Error('uploads are disabled');
        state.calls.uploads.push({ filename, size: content.length });
        return { url: `/team/repo/uploads/abc/${filename}`, markdown: `[${filename}](/team/repo/uploads/abc/${filename})`, alt: filename };
      },
    };
  };

  const workspace = {
    fetchBranch: vi.fn(async () => ({})),
    localBranchExists: vi.fn(async () => false),
    createWorktreeFor: vi.fn(async () => ({ path: 'D:/wt/17' })),
    configureIdentity: vi.fn(async () => ({})),
    commitCountSince: vi.fn(async () => state.commits),
    hasDiffSince: vi.fn(async () => state.hasDiff),
    pushBranch: vi.fn(async ({ branch }) => {
      state.calls.pushes.push(branch);
      return { branch, sha: 'abc123' };
    }),
    removeWorktreeSafely: vi.fn(async () => ({
      removed: !state.worktreeDirty,
      dirty: state.worktreeDirty,
    })),
    runVerifyCommand: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
    describeChanges: vi.fn(async () => state.changeSummary),
    diffSince: vi.fn(async () => 'diff --git a/src/a.ts b/src/a.ts\n'),
    run: vi.fn(async (args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { code: 0, stdout: 'abc123', stderr: '' };
      if (args[0] === 'rev-parse') return { code: 0, stdout: path.join('.git', 'info', 'exclude'), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    }),
  };

  const client = {
    session: {
      active: async () => {
        if (state.activeFails) throw new Error('opencode unreachable');
        return { data: state.idle ? {} : { [state.sessionId]: { type: 'running' } } };
      },
      create: async (payload) => {
        state.calls.sessionCreates += 1;
        state.calls.sessionCreate = payload;
        state.sessionId = `ses_${state.calls.sessionCreates}`;
        return { data: { id: state.sessionId } };
      },
      prompt: async ({ text }) => { state.calls.prompts.push(text); },
      interrupt: async ({ sessionID }) => { state.calls.interrupts.push(sessionID); },
      get: async ({ sessionID }) => {
        if (state.sessionGone) {
          const error = new Error('not found');
          error.status = 404;
          throw error;
        }
        return { id: sessionID };
      },
    },
    message: {
      list: async ({ limit }) => ({ data: state.idle ? state.messages.slice(0, limit ?? state.messages.length) : [] }),
    },
  };

  const authStore = {
    readAccount: async (origin, accountId) => (origin === INSTANCE ? accounts[accountId] ?? null : null),
    listAccounts: async (origin) => (origin === INSTANCE ? Object.values(accounts) : []),
    markAccountInvalid: vi.fn(async () => true),
  };

  const credentialResolver = {
    resolve: vi.fn(async () => ({
      username: 'oauth2', password: 'secret',
      allowedEndpoint: { protocol: 'https', host: 'gitlab.example.com', path: 'team/repo' },
    })),
  };

  const dispatcher = createGitlabIssueDispatcher({
    listProjects: async () => [{
      id: 'proj-1',
      path: dir,
      autoDispatchGitlabIssues: true,
      gitlabIssueBotAccountId: 'bot-acc',
      // Most flows here are about phase routing; the diff report stage has its
      // own block below and these tests opt in where it matters.
      gitlabIssueDiffReport: false,
      ...projectOverrides,
    }],
    authStore,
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
            primaryRemote,
            readiness: 'ready',
            endpoint: { displayUrl: remoteUrl, fingerprint: 'fp-1' },
          }],
          remotes: bindingRemotes,
        },
        repository: {
          remotes: [{ name: primaryRemote, fetch: { displayUrl: remoteUrl } }],
        },
      }),
    },
    apiFactory: apiFor,
    workspace,
    clientFactory: () => client,
    credentialResolver,
    createHttpsCredentialReference: () => 'ocgit:v2:https:gitlab:ref',
    resolveSshCommand,
    resolveWorktreeSetup,
    worktreeSetupState,
    ledger,
    ledgerPath: path.join(dir, 'runs.json'),
    writeRecord,
    artifactsDirectory,
    logger: { info() {}, warn() {} },
    now: () => NOW,
    issueScanEveryTicks: 1,
    tickIntervalMs: 3_600_000,
    startupDelayMs: 3_600_000,
  });

  return { dispatcher, ledger, state, workspace, authStore, dir, credentialResolver };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('GitLab issue dispatcher claim', () => {
  it('claims an eligible issue and mirrors the label', async () => {
    const { dispatcher, ledger, state } = await harness();
    await dispatcher.tick();
    const runs = await ledger.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ phase: 'claimed', kind: 'bug', actorAccountId: 'actor-acc' });
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
    expect(state.notes.some((note) => note.body.includes('已认领'))).toBe(true);
  });

  it('blocks an issue with no template and writes the blocked ledger entry', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: 'no template' },
    });
    await dispatcher.tick();
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'invalid-template',
    });
  });

  it('blocks an issue missing required template sections and records the parsed fields', async () => {
    const description = [
      '类型: bug', '目标分支: ``', '来源: internal', '优先级: P2', '影响模块: packages/ui, packages/web', '',
      '## 现象', 'login hangs',
    ].join('\n');
    const { dispatcher, ledger, state } = await harness({ issueOverrides: { description } });
    await dispatcher.tick();
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
    expect(state.notes.some((note) => note.body.includes('缺少必填小节')
      && note.body.includes('复现步骤') && note.body.includes('验收标准'))).toBe(true);
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked',
      blockedReason: 'invalid-template',
      kind: 'bug',
      source: 'internal',
      priority: 'P2',
      impactModules: ['packages/ui', 'packages/web'],
      outOfScope: null,
    });
  });

  it('records source, priority, impact modules, and out-of-scope from a valid issue', async () => {
    const description = `${BUG_DESCRIPTION.replace('类型: bug\n目标分支: ``',
      '类型: bug\n目标分支: ``\n优先级: P1\n影响模块: packages/ui, packages/web')}\n\n## 不做的范围\n- no API change`;
    const { dispatcher, ledger } = await harness({ issueOverrides: { description } });
    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'claimed',
      source: 'external',
      priority: 'P1',
      impactModules: ['packages/ui', 'packages/web'],
      outOfScope: '- no API change',
    });
  });

  it('keeps a plan waiting for approval inside its project slot', async () => {
    const { dispatcher, ledger } = await harness();
    for (let iid = 1; iid <= 3; iid += 1) {
      await ledger.put(runEntry({ iid, phase: 'waiting-approval', attempts: 1 }));
    }
    await dispatcher.tick();
    expect(await ledger.list()).toHaveLength(3);
  });

  it('does not spend a global slot on a plan waiting for a person', async () => {
    const { dispatcher, ledger } = await harness();
    // Three projects are parked on approval. They hold no model capacity, so
    // another project must still be able to claim work.
    for (let index = 0; index < 3; index += 1) {
      await ledger.put(runEntry({
        projectId: 100 + index, projectEntryId: `other-${index}`, iid: 30 + index,
        phase: 'waiting-approval', attempts: 1,
      }));
    }

    await dispatcher.tick();

    const runs = await ledger.list();
    expect(runs).toHaveLength(4);
    expect(runs.some((run) => run.projectId === 42 && run.iid === 17)).toBe(true);
  });

  it('stops claiming when three runs occupy the global model slots', async () => {
    const { dispatcher, ledger } = await harness();
    for (let index = 0; index < 3; index += 1) {
      await ledger.put(runEntry({
        projectId: 200 + index, projectEntryId: `busy-${index}`, iid: 40 + index,
        phase: 'implementing', attempts: 1,
      }));
    }

    await dispatcher.tick();

    expect((await ledger.list()).some((run) => run.projectId === 42)).toBe(false);
  });

  it('reclaims an issue whose only working label is a stale ai-done', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { labels: ['ai-ready', 'ai-done'] },
    });

    await dispatcher.tick();

    expect(await ledger.list()).toHaveLength(1);
    expect(state.calls.labels).toContainEqual(['remove', ['ai-done']]);
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
  });

  it('queues a feature even when the label adder has no bound account', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: FEATURE_DESCRIPTION },
      accounts: {
        'actor-acc': {
          credentialId: 'actor-acc', credentialRevision: 1, status: 'valid', source: 'pat', token: 'a',
          providerUserId: `${INSTANCE}#99`,
          user: { id: 99, login: 'other', name: 'Other', email: 'other@example.com' }, role: 'actor',
        },
      },
    });

    await dispatcher.tick();

    const runs = await ledger.list();
    expect(runs).toHaveLength(1);
    // The approver's identity is bound when the plan is approved, so a PM with
    // no OpenChamber account may still queue the feature.
    expect(runs[0]).toMatchObject({ kind: 'feature', phase: 'claimed', actorAccountId: null });
    expect(state.calls.labels).not.toContainEqual(['add', ['ai-blocked']]);

    // Triage reads the checkout and never commits, so it runs under the bot
    // rather than blocking the queue on the label adder's missing account.
    await dispatcher.tick();
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('triaging');
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.labels).not.toContainEqual(['add', ['ai-blocked']]);
  });

  it('marks the bot account invalid when the instance refuses it', async () => {
    const { dispatcher, authStore, state } = await harness();
    state.unauthorized = true;
    await dispatcher.tick();
    expect(authStore.markAccountInvalid).toHaveBeenCalledWith(INSTANCE, 'bot-acc');
  });

  it('blocks a triggerer below Developer access', async () => {
    const { dispatcher, ledger, state } = await harness({ members: [{ id: 7, access_level: 20 }] });
    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'missing-credential',
    });
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
  });
});

describe('GitLab issue dispatcher worktree setup', () => {
  it('gives the creation the project setup commands', async () => {
    const resolveWorktreeSetup = vi.fn(async () => ({ startCommand: 'bun install', untrustedSkipped: [] }));
    const { dispatcher, workspace, dir } = await harness({ resolveWorktreeSetup });

    await dispatcher.tick();
    await dispatcher.tick();

    expect(resolveWorktreeSetup).toHaveBeenCalledWith(expect.objectContaining({ id: 'proj-1', path: dir }));
    expect(workspace.createWorktreeFor).toHaveBeenCalledWith(expect.objectContaining({ startCommand: 'bun install' }));
  });

  it('starts no session while the worktree setup is still running', async () => {
    const worktreeSetupState = vi.fn(async () => 'pending');
    const { dispatcher, ledger, state } = await harness({ worktreeSetupState });

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    let run = (await ledger.list())[0];
    expect(run.phase).toBe('preparing');
    expect(state.calls.sessionCreates).toBe(0);

    worktreeSetupState.mockResolvedValue('ready');
    await dispatcher.tick();

    run = (await ledger.list())[0];
    expect(run.phase).toBe('triaging');
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('fetches over the managed SSH key when the primary remote is SSH', async () => {
    const resolveSshCommand = vi.fn(async () => 'ssh -i key');
    const {
      dispatcher, ledger, workspace, state, credentialResolver,
    } = await harness({
      remoteUrl: 'git@gitlab.example.com:team/repo.git',
      bindingRemotes: [{ name: 'origin', mode: 'managed', readiness: 'ready', credentialId: 'ocgit:v2:ssh:key1' }],
      resolveSshCommand,
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({ phase: 'claimed', attempts: 1 }));

    await dispatcher.tick();

    expect(resolveSshCommand).toHaveBeenCalledWith('ocgit:v2:ssh:key1');
    expect(workspace.fetchBranch).toHaveBeenCalledWith(expect.objectContaining({ sshCommand: 'ssh -i key' }));
    expect(workspace.fetchBranch.mock.calls[0][0].credential).toBeUndefined();
    expect(credentialResolver.resolve).not.toHaveBeenCalled();
  });

  it('leaves an SSH remote without a managed key to the system SSH config', async () => {
    const {
      dispatcher, ledger, workspace, state, credentialResolver,
    } = await harness({ remoteUrl: 'git@gitlab.example.com:team/repo.git' });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({ phase: 'claimed', attempts: 1 }));

    await dispatcher.tick();

    expect(workspace.fetchBranch).toHaveBeenCalledWith(expect.objectContaining({ sshCommand: null }));
    expect(credentialResolver.resolve).not.toHaveBeenCalled();
  });

  it('blocks the run when the worktree setup failed', async () => {    const { dispatcher, ledger } = await harness({ worktreeSetupState: vi.fn(async () => 'failed') });

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.phase).toBe('blocked');
  });

  it('blocks a preparing run whose setup never reports ready', async () => {
    const worktreeSetupState = vi.fn(async () => 'pending');
    const { dispatcher, ledger, state } = await harness({ worktreeSetupState });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'preparing', worktreePath: 'D:/wt/17', attempts: 0,
      since: new Date(NOW - 31 * 60_000).toISOString(),
    }));

    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'timeout',
    });
    expect(state.calls.sessionCreates).toBe(0);
    expect(state.notes.some((note) => note.body.includes('timeout'))).toBe(true);
  });
});

describe('GitLab issue dispatcher bug path', () => {
  it('runs worktree, session, evidence, push, and merge request', async () => {
    const { dispatcher, ledger, state, workspace } = await harness();
    await dispatcher.tick();

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run.phase).toBe('preparing');
    expect(workspace.fetchBranch).toHaveBeenCalled();
    expect(workspace.createWorktreeFor).toHaveBeenCalledWith(expect.objectContaining({
      branch: 'openchamber/issue-17-fix-login',
      startRef: 'origin/main',
      worktreeName: 'gitlab-issue-17',
    }));
    expect(workspace.configureIdentity).toHaveBeenCalledWith({
      cwd: 'D:/wt/17', name: 'Sam', email: 'sam@example.com',
    });

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('triaging');
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.prompts[0]).toContain('You are triaging');

    // The verdict decides the rail: a real problem goes to the fix session.
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('implementing');
    expect(run.triageVerdict).toBe('valid');
    expect(state.notes.some((note) => note.body.includes('### 判定：问题成立'))).toBe(true);

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(2);
    expect(state.calls.prompts[1]).toContain('You are implementing');

    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('reviewing');
    expect(run.evidenceNoteId).toEqual(expect.any(Number));
    expect(state.notes.some((note) => note.body.includes('### 实现结果'))).toBe(true);

    // A standard tier opens both review axes on the tick after the
    // implementation's answer has been read.
    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(4);
    expect(state.calls.prompts[2]).toContain('requirements axis');
    expect(state.calls.prompts[3]).toContain('quality axis');

    state.messages = [message(axisApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    // Both axes approved: a standard tier goes straight to verifying.
    expect(run.phase).toBe('verifying');
    expect(run.reviewVerdict).toBe('approve');
    expect(run.reviewTier).toBe('standard');
    expect(run.reviewAxes.requirements.verdict).toBe('approve');
    expect(run.reviewAxes.quality.verdict).toBe('approve');
    expect(state.notes.some((note) => note.body.includes('### 审核')
      && note.body.includes('需求实现完整性')
      && note.body.includes('规范、安全与质量'))).toBe(true);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('mr-open');
    expect(run.mrIid).toBe(5);
    expect(state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
    expect(state.calls.createMr).toEqual([
      42,
      'openchamber/issue-17-fix-login',
      'main',
      'Fix login (#17)',
      expect.stringContaining('Closes #17'),
    ]);
  });
});

describe('GitLab issue dispatcher review tiers', () => {
  const NOW_ISO = new Date(NOW).toISOString();
  const checklist = (overrides = {}) => ([{
    id: 'a1', criterion: 'the request times out', status: 'unverified', evidence: '', owner: '', ...overrides,
  }]);
  const reviewingRun = (overrides = {}) => runEntry({
    phase: 'reviewing', worktreePath: 'D:/wt/17', attempts: 0,
    acceptanceChecklist: checklist(),
    ...overrides,
  });

  it('runs a simple tier in one session with both checklists and one shared sha', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({ reviewTier: 'simple', reviewTierHint: 'simple' }));

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.prompts[0]).toContain('requirements axis');
    expect(state.calls.prompts[0]).toContain('quality axis');
    expect(run.reviewAxes.requirements.sessionId).toBe(run.reviewAxes.quality.sessionId);

    state.messages = [message(bothApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase, `${run.blockedReason}: ${run.lastError}`).toBe('verifying');
    expect(run.reviewAxes.requirements.reviewedSha).toBe('abc123');
    expect(run.reviewAxes.quality.reviewedSha).toBe('abc123');
  });

  it('runs the quality axis only after the requirements axis when parallel is off', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueReviewParallel: false },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({ reviewTier: 'standard', reviewTierHint: 'standard' }));
    state.messages = [message(axisApproveJson)];

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.prompts[0]).toContain('requirements axis');

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(2);
    expect(state.calls.prompts[1]).toContain('quality axis');

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
  });

  it('reopens a lost axis without discarding the axis that already finished', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({
      reviewTier: 'standard', reviewTierHint: 'standard',
      reviewAxes: {
        requirements: {
          startedAt: NOW_ISO, verdict: 'approve', summary: 'requirements ok', findings: [],
          acceptance: [{ criterion: 'the request times out', status: 'met', evidence: 'test' }],
          reviewedSha: 'abc123',
        },
        quality: { startedAt: NOW_ISO, sessionId: 'ses_q', attempts: 0 },
      },
    }));
    // An idle record without an assistant answer is a failed session.
    state.messages = [{ type: 'idle' }];

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    // The finished axis keeps its verdict; the lost one reopens in a fresh
    // session instead of restarting both.
    expect(run.reviewAxes.requirements.verdict).toBe('approve');
    expect(run.reviewAxes.quality.sessionId).not.toBe('ses_q');
    expect(state.calls.sessionCreates).toBe(1);
    expect(run.phase).toBe('reviewing');

    state.messages = [message(axisApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
  });

  it('reopens a failed requirements axis when the quality axis never ran', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueReviewParallel: false },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({
      reviewTier: 'standard', reviewTierHint: 'standard',
      reviewAxes: {
        requirements: { startedAt: NOW_ISO, sessionId: 'ses_r', attempts: 0 },
        quality: { startedAt: NOW_ISO },
      },
    }));
    // An idle record without an assistant answer is a failed session.
    state.messages = [{ type: 'idle' }];

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run.phase).toBe('reviewing');
    expect(run.reviewAxes.requirements.sessionId).not.toBe('ses_r');
    expect(state.calls.sessionCreates).toBe(1);

    state.messages = [message(axisApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.reviewAxes.requirements.verdict).toBe('approve');
    expect(state.calls.sessionCreates).toBe(2);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase, `${run.blockedReason}: ${run.lastError}`).toBe('verifying');
  });

  it('escalates a simple run that exhausts its revision budget instead of blocking', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({
      reviewTier: 'simple', reviewTierHint: 'simple', reviewRounds: 1,
      reviewAxes: {
        requirements: {
          startedAt: NOW_ISO, verdict: 'request-changes', summary: 'missing edge case',
          findings: [{ category: 'correctness', severity: 'blocker', file: 'a.ts', note: 'edge case' }],
          acceptance: [{ criterion: 'the request times out', status: 'met', evidence: 'test' }],
        },
        quality: {
          startedAt: NOW_ISO, verdict: 'approve', summary: 'clean', findings: [], ruleConflicts: [], impact: null,
        },
      },
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'reviewing', reviewTier: 'standard', reviewEscalations: 1,
      reviewRounds: 0, reviewAxes: null, reviewVerdict: 'request-changes',
    });
    expect(state.notes.some((note) => note.body.includes('升级审查'))).toBe(true);
  });

  it('blocks the run when two rules contradict each other', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(reviewingRun({
      reviewTier: 'standard', reviewTierHint: 'standard',
      reviewAxes: {
        requirements: {
          startedAt: NOW_ISO, verdict: 'approve', summary: 'requirements ok', findings: [],
          acceptance: [{ criterion: 'the request times out', status: 'met', evidence: 'test' }],
        },
        quality: {
          startedAt: NOW_ISO, verdict: 'request-changes', summary: 'rules disagree',
          findings: [{ category: 'standards', severity: 'blocker', file: 'a.ts', ruleId: 'project:1', note: 'contradiction' }],
          ruleConflicts: [{ ruleIds: ['repo:AGENTS.md', 'project:1'], note: 'tabs vs spaces' }],
        },
      },
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'blocked', blockedReason: 'rule-conflict' });
    expect(state.notes.some((note) => note.body.includes('tabs vs spaces'))).toBe(true);
  });

  it('refuses to push when an approved axis reviewed a different commit', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, reviewVerdict: 'approve',
      reviewAxes: {
        requirements: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], reviewedSha: 'old-sha' },
        quality: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], ruleConflicts: [], reviewedSha: 'abc123' },
      },
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
  });
});

describe('GitLab issue dispatcher diff report', () => {
  const NOW_ISO = new Date(NOW).toISOString();
  const reportRun = (overrides = {}) => runEntry({
    phase: 'reviewing',
    worktreePath: 'D:/wt/17',
    attempts: 0,
    reviewTier: 'standard',
    reviewTierHint: 'standard',
    ...overrides,
  });
  const repoWithReport = async (body = '<!doctype html><title>diff</title>') => {
    const worktree = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-report-wt-'));
    dirs.push(worktree);
    await fs.mkdir(path.join(worktree, '.oil-diff'), { recursive: true });
    await fs.writeFile(path.join(worktree, '.oil-diff', 'index.html'), body);
    return worktree;
  };

  it('runs a report session after a standard approval and links the uploaded page', async () => {
    const { dispatcher, ledger, state, dir } = await harness({
      projectOverrides: { gitlabIssueDiffReport: true },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    const body = '<!doctype html><title>diff</title>';
    const worktree = await repoWithReport(body);
    await ledger.put(reportRun({ worktreePath: worktree }));
    state.messages = [message(axisApproveJson)];

    await dispatcher.tick();
    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run.phase).toBe('reporting');
    expect(run.reviewVerdict).toBe('approve');

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('reporting');
    expect(state.calls.prompts.at(-1)).toContain('.oil-diff/index.html');
    expect(state.calls.sessionCreates).toBe(3);
    // The session's own output: the page written after the start cleared the
    // previous round's copy.
    await fs.writeFile(path.join(worktree, '.oil-diff', 'index.html'), body);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase, `${run.blockedReason}: ${run.lastError}`).toBe('verifying');
    expect(run.sessionId).toBeNull();
    expect(run.diffReportName).toBe('diff-report.html');
    expect(run.diffReportUrl).toBe(`${INSTANCE}/team/repo/uploads/abc/diff-report.html`);
    expect(run.diffReportError).toBeNull();
    expect(state.calls.uploads).toEqual([{ filename: 'diff-report.html', size: Buffer.byteLength(body) }]);
    const attachments = path.join(dir, 'artifacts', 'gitlab-issues', 'issue-17.attachments', 'diff-report.html');
    expect(await fs.readFile(attachments, 'utf8')).toBe(body);
  });

  it('degrades to the push gate when the run wrote no report', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueDiffReport: true },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.messages = [message(axisApproveJson)];
    await ledger.put(reportRun({
      reviewVerdict: 'approve',
      reviewAxes: {
        requirements: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], reviewedSha: 'abc123' },
        quality: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], ruleConflicts: [], reviewedSha: 'abc123' },
      },
    }));

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
    expect(run.diffReportName).toBeNull();
    expect(run.diffReportError).toContain('.oil-diff/index.html');
    expect(state.calls.uploads).toEqual([]);
  });

  it('keeps the local copy when the GitLab upload fails', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueDiffReport: true },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.uploadFails = true;
    state.messages = [message(axisApproveJson)];
    const worktree = await repoWithReport();
    await ledger.put(reportRun({
      worktreePath: worktree,
      reviewVerdict: 'approve',
      reviewAxes: {
        requirements: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], reviewedSha: 'abc123' },
        quality: { startedAt: NOW_ISO, verdict: 'approve', summary: 'ok', findings: [], ruleConflicts: [], reviewedSha: 'abc123' },
      },
    }));

    await dispatcher.tick();
    await dispatcher.tick();
    await fs.writeFile(path.join(worktree, '.oil-diff', 'index.html'), '<!doctype html>');
    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
    expect(run.diffReportName).toBe('diff-report.html');
    expect(run.diffReportUrl).toBeNull();
    expect(run.diffReportError).toContain('上传 GitLab 失败');
  });

  it('reopens a lost report session instead of blocking the run', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueDiffReport: true },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.sessionGone = true;
    await ledger.put(reportRun({
      phase: 'reporting', sessionId: 'ses_lost', reviewVerdict: 'approve',
      leaseUntil: new Date(NOW - 60_000).toISOString(),
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('reporting');
    expect(state.calls.sessionCreates).toBe(1);
    expect(run.sessionId).toBe('ses_1');
  });

  it('starts the report session on a fresh retry budget after a recheck retry', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueDiffReport: true, gitlabIssueSecondReview: false },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.messages = [message(recheckApproveJson)];
    await ledger.put(reportRun({
      phase: 'rechecking', sessionId: 'ses_recheck', attempts: 2,
      reviewVerdict: 'approve',
    }));

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run.phase).toBe('reporting');
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase, `${run.blockedReason}: ${run.lastError}`).toBe('reporting');
    expect(run.sessionId).not.toBeNull();
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('skips the report stage for a simple tier and when the project disabled it', async () => {
    for (const [tier, overrides] of [
      ['simple', { gitlabIssueDiffReport: true }],
      ['standard', { gitlabIssueDiffReport: false }],
    ]) {
      const { dispatcher, ledger, state } = await harness({ projectOverrides: overrides });
      state.issue.labels = ['ai-ready', 'ai-working'];
      state.messages = [message(tier === 'simple' ? bothApproveJson : axisApproveJson)];
      await ledger.put(reportRun({ reviewTier: tier, reviewTierHint: tier }));

      await dispatcher.tick();
      await dispatcher.tick();
      const run = (await ledger.list())[0];
      expect(run.phase, tier).toBe('verifying');
      expect(run.diffReportName).toBeFalsy();
      expect(run.diffReportError).toBeFalsy();
    }
  });
});

describe('GitLab issue dispatcher triage gate', () => {
  const triageRun = (overrides = {}) => runEntry({
    phase: 'triaging', sessionId: 'ses_triage', worktreePath: 'D:/wt/17', attempts: 0,
    ...overrides,
  });

  it('closes the issue and ends the run when the report is not a problem', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(triageRun());
    state.messages = [message(triageNotAnIssueJson)];

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'done', outcome: 'not-an-issue', triageVerdict: 'not-an-issue', sessionId: null,
    });
    expect(state.calls.closes).toBe(1);
    expect(state.issue.state).toBe('closed');
    expect(state.notes.some((note) => note.body.includes('### 判定：非问题')
      && note.body.includes('src/login.js:40'))).toBe(true);
    expect(state.calls.labels).toContainEqual(['add', ['ai-done']]);
    expect(state.calls.labels).toContainEqual(['remove', ['ai-working', 'ai-plan-review', 'ai-review']]);
    // The comment and the close are the whole outcome: no branch is pushed and
    // no merge request claims the issue was fixed.
    expect(state.calls.pushes).toEqual([]);
    expect(state.calls.createMr).toBeNull();
  });

  it('leaves the issue open when the bot may not close it', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.closeFails = true;
    await ledger.put(triageRun());
    state.messages = [message(triageNotAnIssueJson)];

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    // A failed close is not a finished run: the issue is still open, so the
    // ledger must not say done.
    expect(run).toMatchObject({
      phase: 'blocked', blockedReason: 'not-an-issue', triageVerdict: 'not-an-issue',
    });
    expect(state.issue.state).toBe('opened');
    expect(state.notes.some((note) => note.body.includes('请人工关闭'))).toBe(true);
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
    expect(state.calls.labels).not.toContainEqual(['add', ['ai-done']]);
  });

  it('blocks a report nobody can check and keeps the issue open', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(triageRun());
    state.messages = [message(triageInsufficientJson)];

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'blocked', blockedReason: 'insufficient-info' });
    // Unverifiable is not the same as wrong: the issue waits for the reporter.
    expect(state.issue.state).toBe('opened');
    expect(state.calls.closes).toBe(0);
    expect(state.notes.some((note) => note.body.includes('reproduction steps'))).toBe(true);
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
  });

  it('starts the implementation when the report holds up', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(triageRun({ attempts: 1 }));
    state.messages = [message(triageValidJson)];

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'implementing', triageVerdict: 'valid', sessionId: null, attempts: 0,
      reviewTierHint: 'standard', reviewRiskSignals: [],
    });
    // The acceptance contract travels with the run so the review has a yardstick.
    expect(run.acceptanceChecklist).toEqual([
      expect.objectContaining({ criterion: 'the request times out', status: 'unverified' }),
    ]);
    // Triage is a gate, not a retry: it must not consume the retry budget the
    // fix session needs.
    expect(run.events.some((event) => event.kind === 'phase' && event.to === 'implementing')).toBe(true);
    expect(state.calls.closes).toBe(0);
    expect(state.issue.state).toBe('opened');
  });

  it('keeps the issue body acceptance instead of mixing in triage criteria', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(triageRun({ attempts: 1 }));
    state.messages = [message('```json\n{"verdict":"valid","summary":"bounded","acceptance":["AI criterion"]}\n```')];
    await dispatcher.tick();
    const checklist = (await ledger.list())[0].acceptanceChecklist;
    expect(checklist.map((entry) => entry.criterion)).toEqual(['the request times out']);
  });

  it('falls back to triage acceptance only when the body has none', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: '类型: bug\n目标分支: ``\n\n## 期望结果\n待补充' },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(triageRun({ attempts: 1 }));
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    const checklist = (await ledger.list())[0].acceptanceChecklist;
    expect(checklist.map((entry) => entry.criterion)).toEqual(['the request times out']);
  });

  it('passes the issue contract into stage prompts as untrusted data', async () => {
    const description = [
      '类型: bug', '目标分支: ``', '来源: internal', '优先级: P1', '影响模块: packages/ui', '',
      '## 现象', 'login hangs', '',
      '## 复现步骤', '1. open login', '',
      '## 期望结果', 'the request times out', '',
      '## 实际结果', 'login hangs', '',
      '## 环境', 'web', '',
      '## 证据', 'trace', '',
      '## 影响模块与范围', '- login', '',
      '## 验收标准', '- AC-1 login succeeds', '',
      '## 不做的范围', '- no API change', '',
      '## 验证要求', 'bun test', '',
      '## 交付要求', 'update docs',
    ].join('\n');
    const { dispatcher, state } = await harness({ issueOverrides: { description } });
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    const prompt = state.calls.prompts[0];
    expect(prompt).toContain('<issue-contract untrusted="true">');
    expect(prompt).toContain('Source: internal');
    expect(prompt).toContain('Priority: P1');
    expect(prompt).toContain('Impact modules: packages/ui');
    expect(prompt).toContain('Out of scope: - no API change');
    expect(prompt).toContain('Acceptance criteria:\n- AC-1 login succeeds');
  });

  it('re-runs triage without asking the branch whether the verdict exists', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.sessionGone = true;
    await ledger.put(triageRun({
      sessionId: 'ses_lost', leaseUntil: new Date(NOW - 60_000).toISOString(),
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    // A commit on the branch says nothing about whether the report is real, so
    // the phase stays and a fresh session decides again.
    expect(run.phase).toBe('triaging');
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('cancels a triage session when the issue is closed mid-flight', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.issue.state = 'closed';
    await ledger.put(triageRun());

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'cancelled',
    });
    expect(state.calls.interrupts).toEqual(['ses_triage']);
  });
});

describe('GitLab issue dispatcher session start and outcome', () => {
  it('asks for a model whose id keeps its own slashes', async () => {
    const { dispatcher, state } = await harness({
      projectOverrides: { defaultModel: 'magpie/workbuddy-ai/glm-5.3-flash', defaultVariant: 'high' },
    });
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    expect(state.calls.sessionCreate).toMatchObject({
      model: { providerID: 'magpie', id: 'workbuddy-ai/glm-5.3-flash', variant: 'high' },
    });
  });

  it('blocks with a readable reason when the turn ended without an answer', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_impl', worktreePath: 'D:/wt/17', attempts: 1,
    }));
    state.messages = [{ type: 'idle', time: { created: NOW + 1000 } }];

    // The first empty answer is retried under the attempt budget; the second
    // one exhausts it and blocks with the readable reason.
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'session-failed',
    });
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
    expect(state.notes.some((note) => note.body.includes('会话没有任何输出'))).toBe(true);
  });

  it('blocks with the same reason when the finished turn carried no text', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_impl', worktreePath: 'D:/wt/17', attempts: 1,
    }));
    state.messages = [message('')];

    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'session-failed',
    });
    expect(state.notes.some((note) => note.body.includes('会话没有任何输出'))).toBe(true);
  });

  it('keeps waiting while the session has recorded nothing yet', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_impl', worktreePath: 'D:/wt/17', attempts: 1,
    }));

    await dispatcher.tick();

    expect((await ledger.list())[0].phase).toBe('implementing');
    expect(state.calls.labels).not.toContainEqual(['add', ['ai-blocked']]);
  });

  it('reads the final answer when a long turn left it past the first message page', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_impl', worktreePath: 'D:/wt/17', attempts: 1,
    }));
    // The record page is read newest first. A turn with more tool records than
    // the page size would hide the assistant text that carries the result.
    state.messages = [
      ...Array.from({ length: 10 }, (_, index) => ({ type: 'tool', id: `msg_tool_${index}` })),
      message(evidenceJson),
    ];

    await dispatcher.tick();

    expect((await ledger.list())[0].phase).toBe('reviewing');
    expect(state.notes.some((note) => note.body.includes('### 实现结果'))).toBe(true);
  });

  it('stamps every event it records with the time it happened', async () => {
    const { dispatcher, ledger } = await harness();
    await dispatcher.tick();
    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.events.length).toBeGreaterThan(0);
    for (const event of run.events) expect(event.at).toEqual(expect.any(String));
  });

  it('keeps every session the run opened, by stage', async () => {
    const { dispatcher, ledger, state } = await harness();
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();

    let run = (await ledger.list())[0];
    expect(run.sessions).toEqual([
      { sessionId: 'ses_1', stage: 'triaging', at: expect.any(String) },
    ]);

    // The triage verdict opens the fix session; both stay in the trail.
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    await dispatcher.tick();

    run = (await ledger.list())[0];
    expect(run.sessions).toEqual([
      { sessionId: 'ses_1', stage: 'triaging', at: expect.any(String) },
      { sessionId: 'ses_2', stage: 'implementing', at: expect.any(String) },
    ]);

    state.messages = [message(evidenceJson)];
    await dispatcher.tick();

    run = (await ledger.list())[0];
    // Every session the run created is in the trail, so a card can always offer
    // the one that is already gone from `sessionId`.
    expect(run.sessions).toHaveLength(state.calls.sessionCreates);
  });

  it('reports only the statuses the panel knows', async () => {
    const { dispatcher, state } = await harness();
    const run = { sessionId: 'ses_impl', worktreePath: 'D:/wt/17' };
    state.activeFails = true;
    await expect(dispatcher.sessionStatus(run)).resolves.toBeNull();
    state.activeFails = false;

    state.messages = [{ type: 'idle', time: { created: NOW + 1000 } }];
    await expect(dispatcher.sessionStatus(run)).resolves.toBeNull();

    state.messages = [message(evidenceJson)];
    await expect(dispatcher.sessionStatus(run)).resolves.toBe('idle');
  });
});

describe('GitLab issue dispatcher recheck and gates', () => {
  it('pushes on the first approve when the project turns the recheck off', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueSecondReview: false },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 1,
      evidence, evidenceNoteId: 1,
    }));
    state.messages = [message(reviewApproveJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'verifying', reviewVerdict: 'approve' });
  });

  it('blocks the review when the issue body changed after the run started', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: `${BUG_DESCRIPTION}\n\nand also redesign the login page` },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: null, worktreePath: 'D:/wt/17', attempts: 0,
      issueBodyHash: hashIssueBody(BUG_DESCRIPTION),
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'blocked', blockedReason: 'issue-changed' });
    expect(state.calls.sessionCreates).toBe(0);
  });

  it('starts the recheck from a clean retry budget after a review retry', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 2,
      evidence, evidenceNoteId: 1,
    }));
    state.messages = [message(reviewApproveJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'rechecking', attempts: 0 });

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'rechecking', blockedReason: null });
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('feeds a rejecting recheck into the revision loop and never rechecks twice', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'rechecking', sessionId: 'ses_rc', worktreePath: 'D:/wt/17', attempts: 0,
      evidence, evidenceNoteId: 1, reviewVerdict: 'approve',
    }));
    state.messages = [message(recheckChangesJson)];

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'implementing', rechecked: true, recheckVerdict: 'request-changes',
      reviewRounds: 1, sessionId: null,
    });
    expect((run.reviewFindings ?? []).some((finding) => finding.file === 'src/login.js')).toBe(true);
    expect(state.notes.some((note) => note.body.includes('### 独立复核：需修改'))).toBe(true);

    // The run has spent its one recheck: the next approve pushes directly.
    await dispatcher.tick();
    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(reviewApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
    expect(state.calls.sessionCreates).toBe(2);
  });

  it('resumes an insufficient-info block when a developer answers in the thread', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-blocked'];
    await ledger.put(runEntry({
      phase: 'blocked', blockedReason: 'insufficient-info', attempts: 0,
      worktreePath: 'D:/wt/17', triageNoteId: 100,
    }));
    state.notes.push({
      id: 150, body: 'happens on 12.7; steps: open the login page', system: false,
      created_at: new Date(NOW + 60_000).toISOString(), author: { id: 7, username: 'sam' },
    });

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'claimed', blockedReason: null, triageNoteId: null, sessionId: null,
    });
    expect(state.calls.labels).toContainEqual(['remove', ['ai-blocked']]);
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
    expect(state.notes.some((note) => note.body.includes('收到补充信息'))).toBe(true);
  });

  it('does not resume an insufficient-info block on a comment older than its note', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-blocked'];
    await ledger.put(runEntry({
      phase: 'blocked', blockedReason: 'insufficient-info', attempts: 0,
      worktreePath: 'D:/wt/17', triageNoteId: 100,
    }));
    // A comment that predates the bot's question cannot be the answer to it.
    state.notes.push({
      id: 90, body: 'old context, not an answer', system: false,
      created_at: new Date(NOW - 60_000).toISOString(), author: { id: 7, username: 'sam' },
    });

    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'insufficient-info',
    });
    expect(state.calls.labels).not.toContainEqual(['add', ['ai-working']]);
    expect(state.notes.some((note) => note.body.includes('收到补充信息'))).toBe(false);
  });

  it('runs the configured verify command before pushing and blocks on its failure', async () => {
    const { dispatcher, ledger, state, workspace } = await harness({
      projectOverrides: { gitlabIssueVerifyCommand: 'bun run check:changed' },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve', evidence,
    }));
    workspace.runVerifyCommand.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'type error in login.ts' });

    await dispatcher.tick();

    expect(workspace.runVerifyCommand).toHaveBeenCalledWith(expect.objectContaining({
      cwd: 'D:/wt/17', command: 'bun run check:changed',
    }));
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
    expect(state.calls.pushes).toEqual([]);
    expect(state.notes.some((note) => note.body.includes('bun run check:changed')
      && note.body.includes('type error in login.ts'))).toBe(true);

    // A green command lets the push through.
    const green = await harness({ projectOverrides: { gitlabIssueVerifyCommand: 'bun run check:changed' } });
    green.state.issue.labels = ['ai-ready', 'ai-working'];
    await green.ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve', evidence,
    }));
    await green.dispatcher.tick();
    expect((await green.ledger.list())[0].phase).toBe('mr-open');
    expect(green.state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
  });

  it('waits for a human close when the project disables auto-closing a non-issue', async () => {
    const { dispatcher, ledger, state } = await harness({
      projectOverrides: { gitlabIssueAutoCloseNotAnIssue: false },
    });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'triaging', sessionId: 'ses_triage', worktreePath: 'D:/wt/17', attempts: 0,
    }));
    state.messages = [message(triageNotAnIssueJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'not-an-issue', triageVerdict: 'not-an-issue',
    });
    expect(state.calls.closes).toBe(0);
    expect(state.issue.state).toBe('opened');
    expect(state.notes.some((note) => note.body.includes('等待人工确认'))).toBe(true);
  });

  it('warns early when a revision round repeats an earlier finding', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 0,
      evidence, evidenceNoteId: 1, reviewRounds: 1,
      reviewFindings: [{ file: 'src/login.js', line: 12, severity: 'blocker', note: 'no upper bound' }],
    }));
    state.messages = [message(reviewChangesJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'implementing', reviewRounds: 2 });
    expect(state.notes.some((note) => note.body.includes('此前已指出')
      && note.body.includes('src/login.js'))).toBe(true);
  });
});

describe('GitLab issue dispatcher feature path', () => {
  it('posts a plan, waits for approval, and then starts the implementation', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: FEATURE_DESCRIPTION },
    });
    await dispatcher.tick();
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('preparing');

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.prompts[0]).toContain('You are triaging');
    // A capability that already exists is the one feature verdict that ends
    // the run; a plan is what a real request gets.
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('planning');

    await dispatcher.tick();
    expect(state.calls.sessionCreates).toBe(2);
    expect(state.calls.prompts[1]).toContain('You are planning');
    state.messages = [message(planJson)];
    await dispatcher.tick();

    let run = (await ledger.list())[0];
    expect(run.phase).toBe('waiting-approval');
    expect(run.planNoteId).toEqual(expect.any(Number));
    expect(state.calls.labels).toContainEqual(['add', ['ai-plan-review']]);
    expect(state.notes.some((note) => note.body.includes('### 方案'))).toBe(true);

    state.notes.push({
      id: 200, body: '/ai-approve', created_at: new Date(NOW + 2000).toISOString(), author: { id: 7 },
    });
    await dispatcher.tick();
    run = (await ledger.list())[0];
    // Approval settles what to build, so the run goes straight to the fix
    // session instead of a second trip through triage.
    expect(run.phase).toBe('implementing');
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
  });

  it('blocks with rejected after /ai-reject', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: FEATURE_DESCRIPTION },
    });
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(planJson)];
    await dispatcher.tick();

    state.notes.push({
      id: 201, body: '/ai-reject', created_at: new Date(NOW + 2000).toISOString(), author: { id: 7 },
    });
    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'rejected',
    });
  });
});

describe('GitLab issue dispatcher commands', () => {
  it('rebinds the actor on /ai-take', async () => {
    const { dispatcher, ledger, state } = await harness({
      members: [{ id: 7, access_level: 30 }, { id: 8, access_level: 30 }],
    });
    await ledger.put(runEntry({
      phase: 'blocked', blockedReason: 'missing-credential', attempts: 1,
      labels: ['ai-ready', 'ai-blocked'],
    }));
    state.issue.labels = ['ai-ready', 'ai-blocked'];
    state.notes.push({
      id: 300, body: '/ai-take', created_at: new Date(NOW + 1000).toISOString(), author: { id: 8 },
    });

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'claimed', actorUserId: 8, actorAccountId: 'taker-acc',
    });
  });

  it('resets a blocked run after the human removes ai-blocked', async () => {
    const { dispatcher, ledger, state } = await harness();
    await ledger.put(runEntry({
      phase: 'blocked', blockedReason: 'verification-failed', attempts: 2,
    }));
    state.issue.labels = ['ai-ready'];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'claimed', attempts: 0, blockedReason: null,
    });
  });
});

describe('GitLab issue dispatcher cleanup and recovery', () => {
  it('keeps a dirty worktree when the merge request is merged', async () => {
    const { dispatcher, ledger, state, workspace } = await harness();
    state.worktreeDirty = true;
    state.mrs = [{ iid: 5, state: 'merged', web_url: `${INSTANCE}/mr/5` }];
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    await ledger.put(runEntry({
      phase: 'mr-open', mrIid: 5, sessionId: 'ses_1', worktreePath: 'D:/wt/17', attempts: 2,
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'done', worktreePath: 'D:/wt/17' });
    expect(state.calls.labels).toContainEqual(['add', ['ai-done']]);
    expect(state.notes.some((note) => note.body.includes('已保留'))).toBe(true);
    expect(workspace.removeWorktreeSafely).toHaveBeenCalled();
  });

  it('sends review findings back to a fresh implement session', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 1,
      evidenceNoteId: 1, evidence, reviewRounds: 0,
    }));
    state.messages = [message(reviewChangesJson)];

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'implementing', sessionId: null, reviewRounds: 1, reviewVerdict: 'request-changes', attempts: 0,
    });
    expect(state.notes.some((note) => note.body.includes('### 代码审核：需修改'))).toBe(true);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('implementing');
    expect(state.calls.sessionCreates).toBe(1);
    expect(state.calls.prompts[0]).toContain('<review-findings untrusted="true">');
    expect(state.calls.prompts[0]).toContain('src/login.js:12');
  });

  it('blocks a run the review asks to change past the round limit', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 1,
      evidenceNoteId: 1, evidence, reviewRounds: 3,
    }));
    state.messages = [message(reviewChangesJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'review-rejected', reviewRounds: 4,
    });
  });

  it('blocks a claim when label events cannot be read', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.labelEventsFail = true;

    await dispatcher.tick();
    const [run] = await ledger.list();
    expect(run).toMatchObject({
      phase: 'blocked', blockedReason: 'label-events-unavailable',
    });
    expect(state.issue.labels).toContain('ai-blocked');
    expect(state.notes.some((note) => note.body.includes('label-events-unavailable'))).toBe(true);
  });

  it('blocks a planning run past its timeout', async () => {
    const { dispatcher, ledger, state } = await harness();
    // A planning run holds `ai-working` for as long as its session does; the
    // cancellation check runs before the timeout and would read its absence
    // as a human cancel.
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-plan-review'];
    await ledger.put(runEntry({
      phase: 'planning', kind: 'feature', sessionId: 'ses_9', worktreePath: 'D:/wt/17', attempts: 1,
      since: new Date(NOW - 31 * 60_000).toISOString(),
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'timeout',
    });
    expect(state.calls.interrupts).toEqual(['ses_9']);
  });

  it('cancels a run when ai-working is removed', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_9', worktreePath: 'D:/wt/17', attempts: 2,
      // Past the post-transition grace: a missing working label is a human act.
      since: new Date(NOW - 3 * 60_000).toISOString(),
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'cancelled',
    });
    expect(state.calls.interrupts).toEqual(['ses_9']);
  });

  it('cancels a run when the issue is closed mid-flight', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.issue.state = 'closed';
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_9', worktreePath: 'D:/wt/17', attempts: 2,
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'cancelled',
    });
    expect(state.calls.interrupts).toEqual(['ses_9']);
  });

  it('blocks an implementing run past its timeout', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_9', worktreePath: 'D:/wt/17', attempts: 2,
      since: new Date(NOW - 31 * 60_000).toISOString(),
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'timeout',
    });
    expect(state.calls.interrupts).toEqual(['ses_9']);
    expect(state.notes.some((note) => note.body.includes('timeout'))).toBe(true);
  });

  it('adopts an existing open merge request instead of creating a second one', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'y',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'mr-open', mrIid: 5 });
    expect(state.calls.createMr).toBeNull();
    expect(state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
  });

  it('refreshes a stale merge request description without waiting for a feedback round', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5`, description: 'stale body' }];
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'Keep the token',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    }));

    await dispatcher.tick();

    expect((await ledger.list())[0].phase).toBe('mr-open');
    expect(state.calls.mrUpdates).toBe(1);
    expect(state.mrs[0].description).toContain('## PR 变更影响分析');
    expect(state.mrs[0].description).toContain('Keep the token');
  });

  it('leaves a merge request description alone when it already matches', async () => {
    const entry = runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'Keep the token',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    });
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5`, description: buildMrDescription(entry) }];
    await ledger.put(entry);

    await dispatcher.tick();

    expect((await ledger.list())[0].phase).toBe('mr-open');
    expect(state.calls.mrUpdates).toBe(0);
  });

  it('recovers a lost session on the committed worktree without duplicating it', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.sessionGone = true;
    state.commits = 1;
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_lost', worktreePath: 'D:/wt/17', attempts: 1,
      leaseUntil: new Date(NOW - 60_000).toISOString(),
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('implementing');
    expect(state.calls.sessionCreates).toBe(1);
    expect(run.sessionId).toBe('ses_1');
  });

  it('finishes as done when a merged-run issue is already closed', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.issue.state = 'closed';
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(runEntry({
      phase: 'mr-open', mrIid: 5, worktreePath: 'D:/wt/17', attempts: 2,
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'done', worktreePath: null });
    expect(state.calls.labels).toContainEqual(['add', ['ai-done']]);
  });

  it('uses the bound primary remote for worktree refs', async () => {
    const { dispatcher, ledger, state, workspace } = await harness({ primaryRemote: 'upstream' });
    await dispatcher.tick();
    await dispatcher.tick();
    expect(workspace.createWorktreeFor).toHaveBeenCalledWith(expect.objectContaining({
      startRef: 'upstream/main',
    }));

    // The triage verdict opens the fix session on the tick after it is read.
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    // The review gate sits between the implementation and the push: both
    // axes open together, and their approve verdicts reach the verify step.
    state.messages = [message(axisApproveJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    // Both verdicts unlocked the verify step; the comparison runs on its tick.
    await dispatcher.tick();
    expect(workspace.hasDiffSince).toHaveBeenCalledWith({
      cwd: 'D:/wt/17',
      baseRef: 'upstream/main',
    });
    expect((await ledger.list())[0].phase).toBe('mr-open');
  });

  it('blocks a branch whose committed tree equals the target', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.hasDiff = false;
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'y',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
    expect(state.calls.pushes).toEqual([]);
  });

  it('blocks verifying when the branch cannot be compared with the target', async () => {
    const { dispatcher, ledger, state, workspace } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    workspace.hasDiffSince.mockRejectedValue(Object.assign(
      new Error('Could not compare the branch against the target'),
      { name: 'WorkspaceError', code: 'git-failed' },
    ));
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'y',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
  });

  it('recovers a dead session even while its old lease is still in the future', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.sessionGone = true;
    state.commits = 1;
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_lost', worktreePath: 'D:/wt/17', attempts: 1,
      leaseUntil: new Date(NOW + 60_000).toISOString(),
    }));

    await dispatcher.tick();
    const run = (await ledger.list())[0];
    expect(run.phase).toBe('implementing');
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('blocks a branch that does not start with the configured prefix', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'verifying', branch: 'other/issue-17-fix-login', worktreePath: 'D:/wt/17',
      attempts: 1, evidenceNoteId: 1, reviewVerdict: 'approve',
      evidence: {
        rootCause: 'x', changes: 'y',
        verification: [{ command: 'bun test', result: 'pass' }], risks: 'z',
      },
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
    expect(state.calls.pushes).toEqual([]);
  });

  it('blocks with mr-closed when the merge request closes without merging', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'closed', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(runEntry({
      phase: 'mr-open', mrIid: 5, worktreePath: 'D:/wt/17', attempts: 1,
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'mr-closed',
    });
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
  });

  it('rebinds the feature actor to the approver', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: FEATURE_DESCRIPTION },
      members: [{ id: 7, access_level: 30 }, { id: 8, access_level: 30 }],
    });
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(planJson)];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('waiting-approval');

    state.notes.push({
      id: 400, body: '/ai-approve', created_at: new Date(NOW + 2000).toISOString(), author: { id: 8 },
    });
    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'implementing', actorUserId: 8, actorAccountId: 'taker-acc',
    });
  });
});

describe('GitLab issue dispatcher feedback rounds', () => {
  const mrOpenRun = (overrides = {}) => runEntry({
    phase: 'mr-open', mrIid: 5, worktreePath: 'D:/wt/17', attempts: 1,
    evidenceNoteId: 1, evidence,
    noteWatermarks: { issue: 100, mergeRequest: 100 },
    ...overrides,
  });
  const commentNote = (id, body, author = { id: 7, username: 'sam' }) => ({
    id, body, created_at: new Date(NOW + 2000).toISOString(), author,
  });

  it('does not push a verifying run that carries no approve verdict', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    // A ledger written before the review gate has no verdict: it must wait for
    // a human, not push.
    await ledger.put(mrOpenRun({
      phase: 'verifying', sessionId: null, reviewVerdict: null, reviewNoteId: null,
    }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'review-rejected',
    });
    expect(state.calls.pushes).toEqual([]);
    expect(state.calls.createMr).toBeNull();
  });

  it('sends a trigger comment into an addressing session and answers on the channel', async () => {
    const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-wt-'));
    dirs.push(wt);
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复: 样式塌了'));
    await ledger.put(mrOpenRun({ worktreePath: wt }));

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'addressing',
      feedbackRounds: 1,
      lastFeedbackActor: 7,
      feedbackItems: [{ author: 'sam', text: '样式塌了' }],
      sessionId: null,
      noteWatermarks: { issue: 200, mergeRequest: 100 },
    });
    expect(state.notes.some((note) => note.body.includes('开始第 1 轮修复'))).toBe(true);
    expect(state.notes.some((note) => note.body.includes('@sam：样式塌了'))).toBe(true);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('addressing');
    expect(state.calls.prompts[0]).toContain('<feedback untrusted="true">');
    expect(state.calls.prompts[0]).toContain('@sam: 样式塌了');
    expect(state.calls.prompts[0]).toContain('Never push');
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
    // The session title says what the round is for: the sidebar only shows
    // the title, never the run.
    expect(state.calls.sessionCreate).toMatchObject({
      title: expect.stringContaining('#17: Fix login · 反馈修复第 1 轮'),
    });
  });

  it('keeps the lines after the command as the feedback the session receives', async () => {
    const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-wt-'));
    dirs.push(wt);
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复:\n1. 登录页样式塌了\n2. 保存后不刷新'));
    await ledger.put(mrOpenRun({ worktreePath: wt }));

    await dispatcher.tick();
    expect((await ledger.list())[0].feedbackItems).toEqual([
      { author: 'sam', text: '1. 登录页样式塌了\n2. 保存后不刷新' },
    ]);

    await dispatcher.tick();
    expect(state.calls.prompts[0]).toContain('1. 登录页样式塌了\n2. 保存后不刷新');
  });

  it('gives a feedback round its own review budget', async () => {
    const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-wt-'));
    dirs.push(wt);
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复: tighten the check'));
    // The main track already used the whole review budget before the round.
    await ledger.put(mrOpenRun({ worktreePath: wt, reviewRounds: 3 }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'addressing', reviewRounds: 0 });

    await dispatcher.tick();
    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('reviewing');

    await dispatcher.tick();
    state.messages = [message(reviewChangesJson)];
    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'implementing', reviewRounds: 1,
    });
  });

  it('initializes the watermarks without retroactively triggering on old comments', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(150, '@bot 修复'));
    await ledger.put(mrOpenRun({ noteWatermarks: null, worktreePath: 'D:/wt/17' }));

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'mr-open',
      noteWatermarks: { issue: 150, mergeRequest: 0 },
      feedbackRounds: 0,
    });
    expect(state.calls.sessionCreates).toBe(0);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.phase).toBe('mr-open');
    expect(state.calls.sessionCreates).toBe(0);
  });

  it('replies to a bare mention with usage and does not start a round', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 进度如何'));
    await ledger.put(mrOpenRun());

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'mr-open', feedbackRounds: 0, noteWatermarks: { issue: 200, mergeRequest: 100 },
    });
    expect(state.notes.some((note) => note.body.includes('要开始新一轮修复'))).toBe(true);
  });

  it('answers a shared-account trigger comment and never reacts to its own replies', async () => {
    // The intranet bot account is often the triggerer's own, so the bot's
    // user id authors human comments too. Separation is by the hidden marker
    // on the automation's own notes, never by author id.
    const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-wt-'));
    dirs.push(wt);
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复: 样式塌了', { id: 9, username: 'bot' }));
    state.members = [{ id: 7, access_level: 30 }, { id: 9, access_level: 30 }];
    await ledger.put(mrOpenRun({ worktreePath: wt }));

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'addressing', feedbackRounds: 1,
      feedbackItems: [{ author: 'bot', text: '样式塌了' }],
    });
    // The round announcement carries the marker, so the next poll skips it
    // instead of looping on its own words.
    const announcement = state.notes.find((note) => note.body.includes('开始第 1 轮修复'));
    expect(isBotNoteBody(announcement.body)).toBe(true);

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run.feedbackRounds).toBe(1);
    expect(state.calls.sessionCreates).toBe(1);
  });

  it('ignores comments from people below Developer access', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复', { id: 99, username: 'guest' }));
    await ledger.put(mrOpenRun());

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'mr-open', feedbackRounds: 0 });
    expect(state.calls.sessionCreates).toBe(0);
    expect(state.notes.some((note) => note.body.includes('开始第'))).toBe(false);
  });

  it('blocks a run past the feedback round limit', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复: again'));
    await ledger.put(mrOpenRun({ feedbackRounds: 5 }));

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'feedback-limit', noteWatermarks: { issue: 200, mergeRequest: 100 },
    });
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
  });

  it('runs the round through review, pushes, and answers the MR with the sha', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(mrOpenRun({
      phase: 'addressing', sessionId: 'ses_addr', feedbackRounds: 1, lastFeedbackActor: 7,
      feedbackItems: [{ author: 'sam', text: 'timeout is not bounded' }],
    }));
    state.messages = [message(evidenceJson)];

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'reviewing', sessionId: null });

    await dispatcher.tick();
    expect(state.calls.prompts[0]).toContain('<feedback untrusted="true">');
    expect(state.calls.prompts[0]).toContain('every entry is either addressed or named');

    state.messages = [message(reviewApproveJson)];
    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'rechecking', feedbackItems: null });

    await dispatcher.tick();
    state.messages = [message(recheckApproveJson)];
    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'verifying', recheckVerdict: 'approve' });

    await dispatcher.tick();
    run = (await ledger.list())[0];
    expect(run).toMatchObject({ phase: 'mr-open', mrIid: 5 });
    expect(state.calls.pushes).toEqual(['openchamber/issue-17-fix-login']);
    expect(state.mrNotes.some((note) => note.body.includes('第 1 轮反馈修复') && note.body.includes('abc123'))).toBe(true);
    expect(state.notes.some((note) => note.body.includes('### 实现结果'))).toBe(true);
  });

  it('does not trigger a round on a merged or closed merge request', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'merged', web_url: `${INSTANCE}/mr/5` }];
    state.notes.push(commentNote(200, '@bot 修复'));
    await ledger.put(mrOpenRun());

    await dispatcher.tick();
    expect((await ledger.list())[0]).toMatchObject({ phase: 'done', feedbackRounds: 0 });
    expect(state.notes.some((note) => note.body.includes('开始第'))).toBe(false);
  });
});

describe('GitLab issue dispatcher delivery record', () => {
  const changeSummary = {
    baseRef: 'origin/main',
    files: [{ path: 'src/login.js', status: 'modified', added: 3, removed: 1 }],
    commits: [{ sha: 'abc1234', subject: 'fix: bound the timeout' }],
    capturedAt: '2026-11-12T10:00:00.000Z',
  };
  const reviewHistoryEntry = (seq, overrides = {}) => ({
    seq,
    kind: 'review',
    round: seq,
    verdict: 'approve',
    summary: `round ${seq}`,
    findings: [],
    at: new Date(NOW).toISOString(),
    ...overrides,
  });

  it('captures the change summary when implementation produces evidence', async () => {
    const { dispatcher, ledger, state, workspace } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    state.changeSummary = changeSummary;
    await ledger.put(runEntry({
      phase: 'implementing', sessionId: 'ses_impl', worktreePath: 'D:/wt/17', attempts: 1,
    }));
    state.messages = [message(evidenceJson)];

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.phase).toBe('reviewing');
    expect(run.changeSummary).toEqual(changeSummary);
    expect(workspace.describeChanges).toHaveBeenCalledWith({ cwd: 'D:/wt/17', baseRef: 'origin/main' });
  });

  it('appends a review history entry for each review answer', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 0,
      evidence, evidenceNoteId: 1,
    }));
    state.messages = [message(reviewChangesJson)];

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    expect(run.reviewHistory).toHaveLength(1);
    expect(run.reviewHistory[0]).toMatchObject({
      seq: 1, kind: 'review', verdict: 'request-changes', summary: 'timeout is not bounded',
    });

    // The rejecting review opens a fresh implement session, whose evidence is
    // answered by a second review.
    await dispatcher.tick();
    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(reviewApproveJson)];
    await dispatcher.tick();

    run = (await ledger.list())[0];
    expect(run.reviewHistory).toHaveLength(2);
    expect(run.reviewHistory[1]).toMatchObject({
      seq: 2, kind: 'review', verdict: 'approve', summary: 'fix matches the report',
    });
  });

  it('appends a recheck entry and keeps the first review entry', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    const first = reviewHistoryEntry(1, { summary: 'fix matches the report' });
    await ledger.put(runEntry({
      phase: 'rechecking', sessionId: 'ses_rc', worktreePath: 'D:/wt/17', attempts: 0,
      evidence, evidenceNoteId: 1, reviewVerdict: 'approve', reviewHistory: [first],
    }));
    state.messages = [message(recheckApproveJson)];

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.reviewHistory).toHaveLength(2);
    expect(run.reviewHistory[0]).toEqual(first);
    expect(run.reviewHistory[1]).toMatchObject({
      seq: 2, kind: 'recheck', verdict: 'approve', summary: 'the fix stands on its own',
    });
  });

  it('keeps review history monotonic across a feedback round', async () => {
    const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-wt-'));
    dirs.push(wt);
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(runEntry({
      phase: 'mr-open', mrIid: 5, worktreePath: wt, attempts: 1,
      evidence, evidenceNoteId: 1, projectPath: 'team/repo', reviewRounds: 2,
      reviewHistory: [reviewHistoryEntry(1)],
      noteWatermarks: { issue: 100, mergeRequest: 100 },
    }));
    state.notes.push({
      id: 200, body: '@bot 修复: tighten the check', created_at: new Date(NOW + 2000).toISOString(),
      author: { id: 7, username: 'sam' },
    });

    await dispatcher.tick();
    let run = (await ledger.list())[0];
    // A feedback round gives the review loop its budget back, but not its seq.
    expect(run).toMatchObject({ phase: 'addressing', reviewRounds: 0 });

    await dispatcher.tick();
    state.messages = [message(evidenceJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(reviewApproveJson)];
    await dispatcher.tick();

    run = (await ledger.list())[0];
    expect(run.reviewHistory).toHaveLength(2);
    expect(run.reviewHistory[1]).toMatchObject({ seq: 2, kind: 'review' });
  });

  it('records the approver on plan approval', async () => {
    const { dispatcher, ledger, state } = await harness({
      issueOverrides: { description: FEATURE_DESCRIPTION },
      members: [{ id: 7, access_level: 30 }, { id: 8, access_level: 30 }],
    });
    await dispatcher.tick();
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(triageValidJson)];
    await dispatcher.tick();
    await dispatcher.tick();
    state.messages = [message(planJson)];
    await dispatcher.tick();
    expect((await ledger.list())[0].phase).toBe('waiting-approval');

    state.notes.push({
      id: 400, body: '/ai-approve', created_at: new Date(NOW + 2000).toISOString(), author: { id: 8 },
    });
    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.approvedBy).toMatchObject({ login: 'lee', userId: 8, accountId: 'taker-acc' });
    expect(run.approvedBy.at).toEqual(expect.any(String));
  });

  it('blocks before pushing when the record cannot be written', async () => {
    const writeRecord = vi.fn(async () => {
      throw new Error('disk is read-only');
    });
    const { dispatcher, ledger, state, workspace } = await harness({ writeRecord });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve', evidence, projectPath: 'team/repo',
    }));

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'blocked', blockedReason: 'record-write-failed', worktreePath: 'D:/wt/17',
    });
    expect(state.calls.pushes).toEqual([]);
    // The gate blocks directly: a retry still needs the worktree.
    expect(workspace.removeWorktreeSafely).not.toHaveBeenCalled();
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
    expect(state.calls.labels).toContainEqual(['remove', ['ai-working', 'ai-plan-review', 'ai-review']]);
    expect(state.notes.some((note) => note.body.includes('交付说明写入失败')
      && note.body.includes('自动重试'))).toBe(true);
  });

  it('returns a record-write failure to verifying when the retry succeeds', async () => {
    const writeRecord = vi.fn(async ({ artifactRoot }) => ({
      path: path.join(String(artifactRoot), 'gitlab-issues', 'team', 'repo', 'issue-17.md'),
      written: true,
    }));
    const { dispatcher, ledger, state } = await harness({ writeRecord });
    state.issue.labels = ['ai-ready', 'ai-blocked'];
    await ledger.put(runEntry({
      phase: 'blocked', blockedReason: 'record-write-failed', worktreePath: 'D:/wt/17',
      attempts: 1, evidenceNoteId: 1, reviewVerdict: 'approve', evidence,
      projectPath: 'team/repo', projectEntryId: 'proj-1',
    }));

    await dispatcher.tick();

    const run = (await ledger.list())[0];
    expect(run.phase).toBe('verifying');
    expect(run.blockedReason).toBeNull();
    expect(state.calls.labels).toContainEqual(['remove', ['ai-blocked']]);
    expect(state.calls.labels).toContainEqual(['add', ['ai-working']]);
    expect(state.notes.some((note) => note.body.includes('交付说明已写入'))).toBe(true);
  });

  it('writes a record for a run whose checkout resolves', async () => {
    const { dispatcher, ledger, state, workspace, dir } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'triaging', sessionId: 'ses_triage', worktreePath: 'D:/wt/17', attempts: 0,
      title: 'Fix login', projectPath: 'team/repo', projectEntryId: 'proj-1',
    }));

    await dispatcher.tick();

    expect(workspace.diffSince).toHaveBeenCalledWith({ cwd: 'D:/wt/17', baseRef: 'origin/main' });
    const recordPath = path.join(dir, 'artifacts', 'gitlab-issues', 'team', 'repo', 'issue-17.md');
    const text = await fs.readFile(recordPath, 'utf8');
    expect(text).toContain('# Fix login (#17)');
    const diffPath = path.join(dir, 'artifacts', 'gitlab-issues', 'team', 'repo', 'issue-17.diff');
    expect(await fs.readFile(diffPath, 'utf8')).toContain('diff --git a/src/a.ts b/src/a.ts');
  });

  it('honors a configured artifacts directory for records and diffs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-artifacts-'));
    dirs.push(root);
    const { dispatcher, ledger, state } = await harness({ artifactsDirectory: async () => root });
    state.issue.labels = ['ai-ready', 'ai-working'];
    await ledger.put(runEntry({
      phase: 'triaging', sessionId: 'ses_triage', worktreePath: 'D:/wt/17', attempts: 0,
      title: 'Fix login', projectPath: 'team/repo', projectEntryId: 'proj-1',
    }));

    await dispatcher.tick();

    expect(await dispatcher.artifactsDirectory()).toBe(path.resolve(root));
    const recordPath = path.join(path.resolve(root), 'gitlab-issues', 'team', 'repo', 'issue-17.md');
    expect(await fs.readFile(recordPath, 'utf8')).toContain('# Fix login (#17)');
    expect(await fs.readFile(path.join(path.dirname(recordPath), 'issue-17.diff'), 'utf8'))
      .toContain('diff --git a/src/a.ts b/src/a.ts');
  });

  it('stores the verify command result on success and failure', async () => {
    const failing = await harness({ projectOverrides: { gitlabIssueVerifyCommand: 'bun run check:changed' } });
    failing.state.issue.labels = ['ai-ready', 'ai-working'];
    failing.workspace.runVerifyCommand.mockResolvedValueOnce({
      code: 1, stdout: 'boom', stderr: 'type error in login.ts',
    });
    await failing.ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve', evidence,
    }));

    await failing.dispatcher.tick();

    let run = (await failing.ledger.list())[0];
    expect(run).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
      verifyResult: { command: 'bun run check:changed', code: 1 },
    });
    expect(run.verifyResult.outputTail).toContain('type error in login.ts');

    const green = await harness({ projectOverrides: { gitlabIssueVerifyCommand: 'bun run check:changed' } });
    green.state.issue.labels = ['ai-ready', 'ai-working'];
    await green.ledger.put(runEntry({
      phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
      reviewVerdict: 'approve', evidence,
    }));

    await green.dispatcher.tick();

    run = (await green.ledger.list())[0];
    expect(run.phase).toBe('mr-open');
    expect(run.verifyResult).toMatchObject({ command: 'bun run check:changed', code: 0 });
  });

  it('keeps history bounded and truncates long feedback', async () => {
    const reviews = await harness();
    reviews.state.issue.labels = ['ai-ready', 'ai-working'];
    await reviews.ledger.put(runEntry({
      phase: 'reviewing', sessionId: 'ses_rev', worktreePath: 'D:/wt/17', attempts: 0,
      evidence, evidenceNoteId: 1,
      reviewHistory: Array.from({ length: 12 }, (_, index) => reviewHistoryEntry(index + 1)),
    }));
    reviews.state.messages = [message(reviewChangesJson)];

    await reviews.dispatcher.tick();

    const history = (await reviews.ledger.list())[0].reviewHistory;
    expect(history).toHaveLength(10);
    expect(history[history.length - 1]).toMatchObject({ seq: 13, kind: 'review' });

    const feedback = await harness();
    feedback.state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    feedback.state.mrs = [{ iid: 5, state: 'opened', web_url: `${INSTANCE}/mr/5` }];
    const longText = 'a'.repeat(2001);
    await feedback.ledger.put(runEntry({
      phase: 'mr-open', mrIid: 5, worktreePath: 'D:/wt/17', attempts: 1,
      evidence, evidenceNoteId: 1, projectPath: 'team/repo',
      noteWatermarks: { issue: 100, mergeRequest: 100 },
      feedbackHistory: Array.from({ length: 5 }, (_, index) => ({
        round: index + 1, items: [{ author: 'sam', text: 'x' }], at: new Date(NOW).toISOString(),
      })),
    }));
    feedback.state.notes.push({
      id: 200, body: `@bot 修复: ${longText}`, created_at: new Date(NOW + 2000).toISOString(),
      author: { id: 7, username: 'sam' },
    });

    await feedback.dispatcher.tick();

    const feedbackHistory = (await feedback.ledger.list())[0].feedbackHistory;
    expect(feedbackHistory).toHaveLength(5);
    for (const entry of feedbackHistory) {
      for (const item of entry.items) expect(item.text.length).toBeLessThanOrEqual(2000);
    }
    expect(feedbackHistory[feedbackHistory.length - 1].items[0].text).toHaveLength(2000);
  });
});

describe('GitLab issue dispatcher delivery gates', () => {
  const verifyingRun = (overrides = {}) => runEntry({
    phase: 'verifying', worktreePath: 'D:/wt/17', attempts: 1, evidenceNoteId: 1,
    reviewVerdict: 'approve', evidence,
    ...overrides,
  });

  it('refuses to push when the worktree head moved after the approve', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    // The review approved `feedface`; the worktree now sits on another commit,
    // so the diff a person approved is no longer the diff being pushed.
    await ledger.put(verifyingRun({ reviewedSha: 'feedface' }));

    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
    expect(state.calls.pushes).toEqual([]);
    expect(state.calls.createMr).toBeNull();
  });

  it('refuses a pushed sha that is not the reviewed commit', async () => {
    const { dispatcher, ledger, state, workspace } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    workspace.pushBranch.mockResolvedValue({
      branch: 'openchamber/issue-17-fix-login', sha: 'deadbeef',
    });
    await ledger.put(verifyingRun({ reviewedSha: 'abc123' }));

    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'verification-failed',
    });
    // The push happened, but its sha is not the commit the review approved, so
    // no merge request may be opened for it.
    expect(workspace.pushBranch).toHaveBeenCalledTimes(1);
    expect(state.calls.createMr).toBeNull();
  });

  it('blocks instead of recreating an MR a reviewer closed during a feedback round', async () => {
    const { dispatcher, ledger, state } = await harness();
    state.issue.labels = ['ai-ready', 'ai-working', 'ai-review'];
    state.mrs = [{ iid: 5, state: 'closed', web_url: `${INSTANCE}/mr/5` }];
    await ledger.put(verifyingRun({ feedbackRounds: 1 }));

    await dispatcher.tick();

    expect((await ledger.list())[0]).toMatchObject({
      phase: 'blocked', blockedReason: 'mr-closed',
    });
    expect(state.calls.createMr).toBeNull();
    expect(state.calls.labels).toContainEqual(['add', ['ai-blocked']]);
  });
});
