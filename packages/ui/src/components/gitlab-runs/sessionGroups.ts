/**
 * The sessions of one run, grouped by the rail stop they served.
 *
 * The ledger keeps sessions in the order they opened, not in the order of the
 * rail; a review round and a feedback round can also share one stop. Grouping
 * here gives the detail pane and the archive the same node order and the same
 * round numbers, so a person reading either surface follows one sequence.
 */
import { railOf, railStopOf, sessionTrailOf, type Phase, type Run, type RunSession } from './runModel';

export type SessionGroupEntry = {
  session: RunSession;
  /** 1-based round within a stop that opened more than one session. */
  round: number | null;
};

export type SessionGroup = {
  /** The rail stop these sessions served; null when the ledger names none. */
  stage: string | null;
  /** The 1-based rail number, so a group can point back at the rail. */
  number: number | null;
  sessions: SessionGroupEntry[];
};

const UNKNOWN = '__unknown__';

export const sessionGroupsOf = (run: Run): SessionGroup[] => {
  const stops = railOf(run);
  const current = railStopOf(run.phase === 'blocked' ? run.blockedFrom : run.phase);
  const grouped = new Map<string, RunSession[]>();

  for (const session of sessionTrailOf(run)) {
    const stage = railStopOf(session.stage ?? current);
    const key = stage ?? UNKNOWN;
    const list = grouped.get(key);
    if (list) list.push(session);
    else grouped.set(key, [session]);
  }

  const rank = (stage: string | null) => {
    if (stage === null) return stops.length + 1;
    const index = stops.indexOf(stage as Phase);
    return index === -1 ? stops.length : index;
  };

  return [...grouped.entries()]
    .map(([key, sessions]) => {
      const stage = key === UNKNOWN ? null : key;
      const index = stage === null ? -1 : stops.indexOf(stage as Phase);
      return {
        stage,
        number: index >= 0 ? index + 1 : null,
        sessions: sessions.map((session, position) => ({
          session,
          round: sessions.length > 1 ? position + 1 : null,
        })),
      };
    })
    .sort((left, right) => rank(left.stage) - rank(right.stage));
};
