/**
 * One run as the single sequence the detail pane draws: every rail stop, the
 * state it is in, when it was entered, and the sessions it opened.
 *
 * The rail answers where a run is; the session groups answer what it did there.
 * Reading them together is what lets one vertical line replace both the rail and
 * the separate session list, so the eye never jumps between two orders.
 */
import { railOf, railStopOf, sessionTrailOf, type Phase, type Run } from './runModel';
import { sessionGroupsOf, type SessionGroupEntry } from './sessionGroups';

export type TimelineStopState = 'done' | 'current' | 'blocked' | 'pending';

export type TimelineStop = {
  /** The stop's phase; null for a stage this build does not place on the rail. */
  stage: string | null;
  /** The 1-based rail number; null off the rail. */
  index: number | null;
  state: TimelineStopState;
  /** When the stop was entered, or null when the record carries no time. */
  at: string | null;
  sessions: SessionGroupEntry[];
};

/** The first recorded time that entered a stop: the move, else its session. */
const enteredAt = (run: Run, stage: string): string | null => {
  const moved = run.events.find((event) => {
    if (!event.at) return false;
    const entered = event.kind === 'phase' ? event.to : event.kind === 'session' ? event.phase : null;
    return railStopOf(entered) === stage;
  });
  if (moved?.at) return moved.at;
  return sessionTrailOf(run).find((session) => session.stage === stage && session.at)?.at ?? null;
};

/**
 * Where the run is on the rail, or -1 when the ledger does not say. A blocked
 * run without `blockedFrom` highlights nothing rather than guessing the first
 * stop, because a wrong highlight is worse than none.
 */
const stopIndex = (run: Run, stops: readonly Phase[]): number => {
  const stage = railStopOf(run.phase === 'blocked' ? run.blockedFrom : run.phase);
  return stage ? stops.indexOf(stage as Phase) : -1;
};

export const timelineOf = (run: Run, options?: { completed?: boolean }): TimelineStop[] => {
  const stops = railOf(run);
  const groups = sessionGroupsOf(run);
  const groupOf = new Map(groups.map((group) => [group.stage, group] as const));
  const currentIndex = stopIndex(run, stops);
  const blockedIndex = run.phase === 'blocked' ? currentIndex : -1;
  const completed = options?.completed ?? run.phase === 'done';

  const stateOf = (index: number): TimelineStopState => {
    if (completed) return 'done';
    if (index === blockedIndex) return 'blocked';
    if (index < currentIndex) return 'done';
    if (index === currentIndex) return 'current';
    return 'pending';
  };

  const onRail: TimelineStop[] = stops.map((stage, position) => ({
    stage,
    index: position + 1,
    state: stateOf(position),
    at: enteredAt(run, stage),
    sessions: groupOf.get(stage)?.sessions ?? [],
  }));

  // A stage this build does not know, or none at all, still carries sessions:
  // append it after the rail instead of dropping work that happened.
  const offRail: TimelineStop[] = groups
    .filter((group) => group.stage === null || !stops.includes(group.stage as Phase))
    .map((group) => ({
      stage: group.stage,
      index: null,
      state: 'pending' as const,
      at: group.sessions.find((entry) => entry.session.at)?.session.at ?? null,
      sessions: group.sessions,
    }));

  return [...onRail, ...offRail];
};
