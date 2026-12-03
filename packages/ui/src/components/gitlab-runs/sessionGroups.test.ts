import { describe, expect, test } from 'bun:test';

import { sessionGroupsOf } from './sessionGroups';
import { makeRun } from './workbench/runFixture';

const at = (minute: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minute * 60_000).toISOString();

describe('session groups', () => {
  test('orders groups by the rail, not by when a session happened to open', () => {
    const groups = sessionGroupsOf(makeRun({
      phase: 'mr-open',
      sessions: [
        { sessionId: 'late', stage: 'mr-open', at: at(30) },
        { sessionId: 'first', stage: 'implementing', at: at(10) },
        { sessionId: 'review', stage: 'reviewing', at: at(20) },
      ],
    }));

    expect(groups.map((group) => group.stage)).toEqual(['implementing', 'reviewing', 'mr-open']);
    expect(groups.map((group) => group.number)).toEqual([4, 5, 8]);
  });

  test('numbers the rounds of a stop that opened more than one session', () => {
    const groups = sessionGroupsOf(makeRun({
      phase: 'mr-open',
      sessions: [
        { sessionId: 'review-1', stage: 'reviewing', at: at(10) },
        { sessionId: 'review-2', stage: 'reviewing', at: at(20) },
        { sessionId: 'impl', stage: 'implementing', at: at(30) },
      ],
    }));

    const review = groups.find((group) => group.stage === 'reviewing');
    expect(review?.sessions.map((entry) => entry.round)).toEqual([1, 2]);
    const impl = groups.find((group) => group.stage === 'implementing');
    expect(impl?.sessions.map((entry) => entry.round)).toEqual([null]);
  });

  test('draws the feedback loop at the stop it looped from', () => {
    const groups = sessionGroupsOf(makeRun({
      phase: 'addressing',
      sessions: [
        { sessionId: 'fix', stage: 'mr-open', at: at(10) },
        { sessionId: 'feedback', stage: 'addressing', at: at(20) },
      ],
    }));

    expect(groups).toHaveLength(1);
    expect(groups[0].stage).toBe('mr-open');
    expect(groups[0].number).toBe(8);
    expect(groups[0].sessions.map((entry) => entry.round)).toEqual([1, 2]);
  });

  test('keeps a run with only a current session on its own stop', () => {
    const groups = sessionGroupsOf(makeRun({ phase: 'reviewing', sessionId: 'current', sessions: [] }));

    expect(groups).toHaveLength(1);
    expect(groups[0].stage).toBe('reviewing');
    expect(groups[0].sessions[0].session.sessionId).toBe('current');
  });

  test('puts a stage this build does not know after the rail', () => {
    const groups = sessionGroupsOf(makeRun({
      phase: 'done',
      sessions: [
        { sessionId: 'known', stage: 'implementing', at: at(10) },
        { sessionId: 'unknown', stage: 'future-stage', at: at(20) },
      ],
    }));

    expect(groups.map((group) => group.stage)).toEqual(['implementing', 'future-stage']);
    expect(groups[1].number).toBeNull();
  });

  test('has nothing to group when the run never opened a session', () => {
    expect(sessionGroupsOf(makeRun({ phase: 'claimed', sessions: [] }))).toEqual([]);
  });
});
