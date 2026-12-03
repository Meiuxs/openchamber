/**
 * Every automation session, grouped by project and then by the run that opened
 * it.
 *
 * The sessions archive answers "where did that session go", so the grouping is
 * the shape a person remembers: the project, the issue, then the stops the run
 * passed. Within a run the sessions keep the rail order the detail pane uses,
 * so the same run reads the same in both places.
 */
import { sessionGroupsOf } from '../sessionGroups';
import { sessionTrailOf, type Run, type RunSession } from '../runModel';

export type ArchiveSession = {
  run: Run;
  session: RunSession;
  /** The rail stop the session served, or null when the ledger names none. */
  stage: string | null;
  /** The stop's 1-based rail number; null for a stop this build does not know. */
  number: number | null;
  /** 1-based round within a stop that opened more than one session. */
  round: number | null;
};

export type ArchiveRun = { run: Run; sessions: ArchiveSession[] };

export type ArchiveProject = {
  /** The settings entry, or null for a run whose project is no longer known. */
  id: string | null;
  label: string;
  runs: ArchiveRun[];
  sessionCount: number;
};

const OTHER = '__other__';

const timeOf = (iso: string | null): number => {
  if (!iso) return Number.NEGATIVE_INFINITY;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
};

/** Newest activity first; a run without a time sorts last rather than first. */
const compareRuns = (a: Run, b: Run): number => (
  timeOf(b.updatedAt ?? b.since) - timeOf(a.updatedAt ?? a.since) || a.key.localeCompare(b.key)
);

export const sessionArchiveOf = (
  runs: readonly Run[],
  projectLabelOf: (run: Run) => string,
): ArchiveProject[] => {
  const byProject = new Map<string, { id: string | null; label: string; runs: ArchiveRun[] }>();

  for (const run of runs) {
    const sessions: ArchiveSession[] = sessionGroupsOf(run).flatMap((group) => (
      group.sessions.map((entry) => ({
        run,
        session: entry.session,
        stage: group.stage,
        number: group.number,
        round: entry.round,
      }))
    ));
    // A run that never opened a session has nothing to archive.
    if (sessions.length === 0) continue;

    const key = run.projectEntryId ?? OTHER;
    const label = projectLabelOf(run);
    const bucket = byProject.get(key);
    if (bucket) bucket.runs.push({ run, sessions });
    else byProject.set(key, { id: run.projectEntryId ?? null, label, runs: [{ run, sessions }] });
  }

  return [...byProject.entries()]
    .map(([key, bucket]) => ({
      id: bucket.id,
      label: bucket.label,
      runs: [...bucket.runs].sort((left, right) => compareRuns(left.run, right.run)),
      sessionCount: bucket.runs.reduce((total, entry) => total + entry.sessions.length, 0),
      key,
    }))
    .sort((left, right) => {
      // A run whose project is gone sorts after the projects we can still name.
      if (left.key === OTHER) return 1;
      if (right.key === OTHER) return -1;
      return left.label.localeCompare(right.label);
    })
    .map(({ id, label, runs, sessionCount }) => ({ id, label, runs, sessionCount }));
};

/** Every session of every listed run, for one title read per session. */
export const archiveSessionRequests = (
  projects: readonly ArchiveProject[],
): Array<{ sessionId: string; directory: string | null }> => projects.flatMap((project) => (
  project.runs.flatMap(({ run, sessions }) => sessions.map(({ session }) => ({
    sessionId: session.sessionId,
    directory: run.worktreePath,
  })))
));

/** Whether the ledger recorded any session at all. */
export const hasArchivedSessions = (runs: readonly Run[]): boolean => (
  runs.some((run) => sessionTrailOf(run).length > 0)
);
