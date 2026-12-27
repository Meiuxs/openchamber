import { opencodeClient } from '@/lib/opencode/client';
import { countPatch } from './liveActivitySummary';
import { projectTurnIndexes } from './projectTurnIndexes';
import { normalizeDiffPath, selectDiffPathMatch } from './diffPaths';
import type { TurnChangedFile, TurnProjectionResult, TurnRecord } from './types';

interface TurnDiffEntry {
    file: string;
    patch?: string;
    additions?: number;
    deletions?: number;
}

export type TurnDiffStats = { additions: number; deletions: number };

type TurnDiffBackfillEntry =
    | { state: 'pending' }
    | { state: 'done'; stats: Map<string, TurnDiffStats> }
    | { state: 'failed' };

export const parseTurnDiffStats = (entries: readonly TurnDiffEntry[]): Map<string, TurnDiffStats> => {
    const stats = new Map<string, TurnDiffStats>();
    for (const entry of entries) {
        if (typeof entry.file !== 'string' || entry.file === '') continue;
        const counts = typeof entry.additions === 'number' && typeof entry.deletions === 'number'
            ? { additions: entry.additions, deletions: entry.deletions }
            : countPatch(entry.patch);
        // An entry without countable hunks stays out: no stats must not read as
        // an authoritative 0/0 for the file.
        if (!counts) continue;
        stats.set(normalizeDiffPath(entry.file), counts);
    }
    return stats;
};

export const applyTurnDiffStats = (
    files: readonly TurnChangedFile[],
    stats: ReadonlyMap<string, TurnDiffStats>,
): TurnChangedFile[] | undefined => {
    let changed = false;
    const next = files.map((file) => {
        if (file.additions !== undefined || file.deletions !== undefined) return file;
        const counts = selectDiffPathMatch(file.file, stats.entries(), ([path]) => path)?.[1];
        if (!counts) return file;
        changed = true;
        return { ...file, additions: counts.additions, deletions: counts.deletions };
    });
    return changed ? next : undefined;
};

const backfillTurn = (turn: TurnRecord, stats: ReadonlyMap<string, TurnDiffStats>): TurnRecord | undefined => {
    const files = turn.changedFiles;
    if (!files || !files.some((file) => file.additions === undefined)) return undefined;
    const merged = applyTurnDiffStats(files, stats);
    if (!merged) return undefined;
    // A new record identity lets the row memo comparators see the filled counts.
    // Copying property descriptors keeps the other lazy turn getters untouched.
    // SAFETY: Object.create copies this turn's own property descriptors, so the result has the TurnRecord shape.
    const next = Object.create(
        Object.getPrototypeOf(turn),
        Object.getOwnPropertyDescriptors(turn),
    ) as TurnRecord;
    Object.defineProperty(next, 'changedFiles', {
        value: merged,
        enumerable: true,
        configurable: true,
        writable: true,
    });
    return next;
};

export const fetchTurnDiffStats = async (
    sessionId: string,
    turnId: string,
    directory?: string | null,
): Promise<Map<string, TurnDiffStats>> => {
    const entries = await opencodeClient.getSessionTurnDiff(sessionId, { from: turnId, directory });
    return parseTurnDiffStats(entries);
};

export const TURN_DIFF_BACKFILL_CONCURRENCY = 2;

type FetchTurnDiffStats = typeof fetchTurnDiffStats;

export interface TurnDiffBackfill {
    getState(turnId: string): TurnDiffBackfillEntry | undefined;
    schedule(turnId: string, sessionId: string, directory?: string | null): boolean;
    backfill(projection: TurnProjectionResult): TurnProjectionResult;
    reset(): void;
}

interface CreateTurnDiffBackfillOptions {
    fetchStats?: FetchTurnDiffStats;
    concurrency?: number;
    onSettled?: () => void;
}

export const createTurnDiffBackfill = ({
    fetchStats = fetchTurnDiffStats,
    concurrency = TURN_DIFF_BACKFILL_CONCURRENCY,
    onSettled,
}: CreateTurnDiffBackfillOptions = {}): TurnDiffBackfill => {
    const entries = new Map<string, TurnDiffBackfillEntry>();
    const queue: { turnId: string; sessionId: string; directory?: string | null }[] = [];
    const limit = Math.max(1, Math.floor(concurrency));
    let active = 0;
    let generation = 0;
    let revision = 0;
    let cachedBase: TurnProjectionResult | null = null;
    let cachedRevision = -1;
    let cachedResult: TurnProjectionResult | null = null;

    const drain = () => {
        const runGeneration = generation;
        while (active < limit && queue.length > 0) {
            const task = queue.shift();
            if (!task) break;
            active += 1;
            void fetchStats(task.sessionId, task.turnId, task.directory).then(
                (stats) => {
                    if (runGeneration !== generation) return;
                    entries.set(task.turnId, { state: 'done', stats });
                    revision += 1;
                    onSettled?.();
                },
                () => {
                    if (runGeneration === generation) entries.set(task.turnId, { state: 'failed' });
                },
            ).finally(() => {
                if (runGeneration !== generation) return;
                active -= 1;
                drain();
            });
        }
    };

    return {
        getState: (turnId) => entries.get(turnId),
        schedule: (turnId, sessionId, directory) => {
            if (entries.has(turnId)) return false;
            entries.set(turnId, { state: 'pending' });
            queue.push({ turnId, sessionId, directory });
            drain();
            return true;
        },
        backfill: (projection) => {
            if (projection === cachedBase && revision === cachedRevision && cachedResult) return cachedResult;
            let changed = false;
            const turns = projection.turns.map((turn) => {
                const entry = entries.get(turn.turnId);
                if (entry?.state !== 'done') return turn;
                const next = backfillTurn(turn, entry.stats);
                if (!next) return turn;
                changed = true;
                return next;
            });
            const result = changed
                ? { ...projection, turns, indexes: projectTurnIndexes(turns).indexes }
                : projection;
            cachedBase = projection;
            cachedRevision = revision;
            cachedResult = result;
            return result;
        },
        reset: () => {
            entries.clear();
            queue.length = 0;
            active = 0;
            generation += 1;
            revision += 1;
        },
    };
};
