import { describe, expect, test } from 'bun:test';

import { makeRun } from './workbench/runFixture';
import { railOf, type Run } from './runModel';
import { timelineOf } from './runTimeline';

const events: Run['events'] = [
  { at: '2026-11-15T09:12:00.000Z', kind: 'phase', to: 'claimed' },
  { at: '2026-11-15T09:20:00.000Z', kind: 'phase', to: 'implementing' },
];

describe('the run timeline', () => {
  test('names every rail stop and marks the one the run is in', () => {
    const run = makeRun({ phase: 'implementing', events });
    const stops = timelineOf(run);

    expect(stops.map((stop) => stop.stage)).toEqual(railOf(run));
    expect(stops[0].at).toBe('2026-11-15T09:12:00.000Z');
    expect(stops.find((stop) => stop.stage === 'implementing')?.state).toBe('current');
    expect(stops.filter((stop) => stop.state === 'done')).toHaveLength(3);
    expect(stops.filter((stop) => stop.state === 'pending')).toHaveLength(railOf(run).length - 4);
  });

  test('marks the stop a blocked run was blocked from, not a stop of its own', () => {
    const stops = timelineOf(makeRun({ phase: 'blocked', blockedFrom: 'reviewing', events }));

    expect(stops.find((stop) => stop.stage === 'reviewing')?.state).toBe('blocked');
    expect(stops.some((stop) => stop.stage === 'blocked')).toBe(false);
    expect(stops.find((stop) => stop.stage === 'implementing')?.state).toBe('done');
  });

  test('guesses no stop when the ledger does not say where it blocked', () => {
    const stops = timelineOf(makeRun({ phase: 'blocked', blockedFrom: null }));

    expect(stops.some((stop) => stop.state === 'blocked' || stop.state === 'current')).toBe(false);
    expect(stops.every((stop) => stop.state === 'pending')).toBe(true);
  });

  test('keeps a stage this build does not know after the rail, with its sessions', () => {
    const stops = timelineOf(makeRun({
      sessions: [{ sessionId: 'future', stage: 'future-stage', at: '2026-11-15T09:40:00.000Z' }],
    }));
    const last = stops[stops.length - 1];

    expect(last.stage).toBe('future-stage');
    expect(last.index).toBeNull();
    expect(last.sessions.map((entry) => entry.session.sessionId)).toEqual(['future']);
    expect(last.at).toBe('2026-11-15T09:40:00.000Z');
  });

  test('carries the sessions of a stop and their rounds', () => {
    const stops = timelineOf(makeRun({
      phase: 'mr-open',
      sessions: [
        { sessionId: 'impl', stage: 'implementing', at: '2026-11-15T09:20:00.000Z' },
        { sessionId: 'review-1', stage: 'reviewing', at: '2026-11-15T09:30:00.000Z' },
        { sessionId: 'review-2', stage: 'reviewing', at: '2026-11-15T09:50:00.000Z' },
      ],
    }));
    const reviewing = stops.find((stop) => stop.stage === 'reviewing');

    expect(reviewing?.sessions.map((entry) => entry.round)).toEqual([1, 2]);
    expect(stops.find((stop) => stop.stage === 'implementing')?.sessions).toHaveLength(1);
    expect(stops.find((stop) => stop.stage === 'claimed')?.sessions).toHaveLength(0);
  });

  test('leaves the clock empty rather than inventing one', () => {
    expect(timelineOf(makeRun({ phase: 'claimed', events: [] }))[0].at).toBeNull();
  });
});
