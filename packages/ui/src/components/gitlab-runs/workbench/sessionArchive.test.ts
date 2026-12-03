import { describe, expect, test } from 'bun:test';

import { makeRun } from './runFixture';
import { archiveSessionRequests, hasArchivedSessions, sessionArchiveOf } from './sessionArchive';

const at = (minute: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minute * 60_000).toISOString();

const projectOf = (run: { projectEntryId?: string | null }) => (
  run.projectEntryId === 'p1' ? 'Alpha' : run.projectEntryId === 'p2' ? 'Beta' : ''
);

describe('the sessions archive', () => {
  test('groups sessions under the project and run that own them', () => {
    const alpha = makeRun({
      key: 'alpha|1',
      projectEntryId: 'p1',
      worktreePath: '/worktrees/1',
      updatedAt: at(30),
      sessions: [{ sessionId: 'a1', stage: 'implementing', at: at(5) }],
    });
    const beta = makeRun({
      key: 'beta|2',
      projectEntryId: 'p2',
      worktreePath: '/worktrees/2',
      updatedAt: at(20),
      sessions: [{ sessionId: 'b1', stage: 'reviewing', at: at(10) }],
    });

    const projects = sessionArchiveOf([alpha, beta], projectOf);

    expect(projects.map((project) => project.label)).toEqual(['Alpha', 'Beta']);
    expect(projects.map((project) => project.sessionCount)).toEqual([1, 1]);
    expect(projects[0].runs[0].sessions[0].session.sessionId).toBe('a1');
  });

  test('lists the newest run first and keeps the rail order inside a run', () => {
    const older = makeRun({
      key: 'older',
      projectEntryId: 'p1',
      updatedAt: at(10),
      sessions: [
        { sessionId: 'report', stage: 'mr-open', at: at(9) },
        { sessionId: 'fix', stage: 'implementing', at: at(2) },
        { sessionId: 'review', stage: 'reviewing', at: at(5) },
      ],
    });
    const newer = makeRun({
      key: 'newer',
      projectEntryId: 'p1',
      updatedAt: at(40),
      sessions: [{ sessionId: 'only', stage: 'implementing', at: at(30) }],
    });

    const projects = sessionArchiveOf([older, newer], projectOf);
    const runs = projects[0].runs;

    expect(runs.map((entry) => entry.run.key)).toEqual(['newer', 'older']);
    expect(runs[1].sessions.map((entry) => entry.session.sessionId)).toEqual(['fix', 'review', 'report']);
    expect(runs[1].sessions.map((entry) => entry.number)).toEqual([4, 5, 8]);
  });

  test('numbers the rounds of a stop that opened more than one session', () => {
    const run = makeRun({
      projectEntryId: 'p1',
      sessions: [
        { sessionId: 'review-1', stage: 'reviewing', at: at(5) },
        { sessionId: 'review-2', stage: 'reviewing', at: at(6) },
      ],
    });

    const sessions = sessionArchiveOf([run], projectOf)[0].runs[0].sessions;
    expect(sessions.map((entry) => entry.round)).toEqual([1, 2]);
  });

  test('names a run whose project is gone last, under its own heading', () => {
    const known = makeRun({ key: 'known', projectEntryId: 'p1', sessions: [{ sessionId: 'a', stage: 'implementing', at: at(1) }] });
    const orphan = makeRun({ key: 'orphan', projectEntryId: null, sessions: [{ sessionId: 'b', stage: 'implementing', at: at(2) }] });

    const projects = sessionArchiveOf([orphan, known], projectOf);

    expect(projects.map((project) => project.id)).toEqual(['p1', null]);
    expect(projects[1].label).toBe('');
  });

  test('leaves out a run that never opened a session', () => {
    const idle = makeRun({ projectEntryId: 'p1', phase: 'claimed', sessions: [], sessionId: null });

    expect(sessionArchiveOf([idle], projectOf)).toEqual([]);
    expect(hasArchivedSessions([idle])).toBe(false);
  });

  test('asks for each session title once, with the run it belongs to', () => {
    const run = makeRun({
      projectEntryId: 'p1',
      worktreePath: '/worktrees/7',
      sessions: [
        { sessionId: 'first', stage: 'implementing', at: at(1) },
        { sessionId: 'second', stage: 'reviewing', at: at(2) },
      ],
    });
    const projects = sessionArchiveOf([run], projectOf);

    expect(archiveSessionRequests(projects)).toEqual([
      { sessionId: 'first', directory: '/worktrees/7' },
      { sessionId: 'second', directory: '/worktrees/7' },
    ]);
    expect(hasArchivedSessions([run])).toBe(true);
  });
});
