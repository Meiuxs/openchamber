import type { Run } from '../runModel';

/**
 * A full run record in the shape the schema infers, so tests can override one
 * field and keep every other one checked. Only tests import this.
 */
export const makeRun = (overrides: Partial<Run> = {}): Run => ({
  key: 'run-1',
  origin: 'gitlab.example.com',
  projectEntryId: 'project-1',
  iid: 5,
  title: 'a run',
  kind: 'bug',
  phase: 'implementing',
  blockedReason: null,
  blockedFrom: null,
  lastError: null,
  branch: null,
  targetBranch: null,
  worktreePath: null,
  mrIid: null,
  issueUrl: null,
  mrUrl: null,
  attempts: 1,
  reviewRounds: 0,
  feedbackRounds: 0,
  reviewVerdict: null,
  triageVerdict: null,
  outcome: null,
  since: '2026-11-15T09:40:00.000Z',
  updatedAt: null,
  sessionId: null,
  sessionStatus: null,
  sessions: [],
  events: [],
  issueState: null,
  triage: null,
  plan: null,
  evidence: null,
  reviewFindings: [],
  reviewImpact: null,
  ...overrides,
});
