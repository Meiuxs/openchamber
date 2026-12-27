import { describe, expect, test } from 'bun:test';
import {
    applyTurnDiffStats,
    createTurnDiffBackfill,
    parseTurnDiffStats,
    type TurnDiffStats,
} from './turnDiffBackfill';
import type { TurnChangedFile, TurnProjectionResult, TurnRecord } from './types';

function turnRecord(turnId: string, changedFiles: TurnChangedFile[] | undefined): TurnRecord {
    const userMessage = {
        info: { id: turnId, sessionID: 'session', role: 'user', time: { created: 1 } },
        parts: [{ type: 'text', id: 'request', messageID: turnId, sessionID: 'session', text: 'Request' }],
    };
    const record = {
        turnId,
        userMessageId: turnId,
        userMessage,
        messages: [],
        assistantMessageIds: ['a1'],
        assistantMessages: [],
        activityParts: [],
        summary: {},
        hasTools: false,
        hasReasoning: false,
        changedFiles,
        stream: { isStreaming: false, isRetrying: false },
    } as TurnRecord;
    return record;
}

function projection(turns: TurnRecord[]): TurnProjectionResult {
    return {
        turns,
        indexes: { turnById: new Map(), messageToTurnId: new Map(), messageMetaById: new Map() },
        lastTurnId: turns[turns.length - 1]?.turnId ?? null,
        lastTurnMessageIds: new Set<string>(),
        ungroupedMessageIds: new Set<string>(),
    };
}

const settle = async () => {
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
};

describe('parseTurnDiffStats', () => {
    test('uses the server-computed counts of a write-created file', () => {
        const stats = parseTurnDiffStats([
            { file: 'src/new-file.ts', patch: '', additions: 12, deletions: 0 },
        ]);
        expect(stats.get('src/new-file.ts')).toEqual({ additions: 12, deletions: 0 });
    });

    test('counts patch hunks when the entry carries no counts (overwrite)', () => {
        const stats = parseTurnDiffStats([
            {
                file: 'src/overwritten.ts',
                patch: '@@ -1,1 +1,2 @@\n-before\n+after\n+added',
            },
        ]);
        expect(stats.get('src/overwritten.ts')).toEqual({ additions: 2, deletions: 1 });
    });

    test('drops entries without countable hunks instead of fabricating 0', () => {
        const stats = parseTurnDiffStats([
            { file: 'src/binary.png' },
            { file: '', additions: 3, deletions: 1 },
        ]);
        expect(stats.size).toBe(0);
    });
});

describe('applyTurnDiffStats', () => {
    test('fills a write-created file with the diff counts and keeps inTurnDiff', () => {
        const files: TurnChangedFile[] = [{ file: 'src/new-file.ts', inTurnDiff: true }];
        const stats = parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 12, deletions: 0 }]);
        expect(applyTurnDiffStats(files, stats)).toEqual([
            { file: 'src/new-file.ts', additions: 12, deletions: 0, inTurnDiff: true },
        ]);
    });

    test('leaves files the diff does not contain and already-complete files alone', () => {
        const files: TurnChangedFile[] = [
            { file: 'src/missing.ts', inTurnDiff: true },
            { file: 'src/counted.ts', additions: 1, deletions: 1, inTurnDiff: true },
        ];
        const stats = parseTurnDiffStats([{ file: 'counted.ts', additions: 9, deletions: 9 }]);
        expect(applyTurnDiffStats(files, stats)).toBeUndefined();
        expect(files[1]).toEqual({ file: 'src/counted.ts', additions: 1, deletions: 1, inTurnDiff: true });
    });

    test('returns nothing to change when the fetch failed and stats are empty', () => {
        const files: TurnChangedFile[] = [{ file: 'src/new-file.ts', inTurnDiff: true }];
        expect(applyTurnDiffStats(files, parseTurnDiffStats([]))).toBeUndefined();
        expect(files[0]?.additions).toBeUndefined();
    });

    test('prefers the most specific suffix over another file sharing the tail', () => {
        const files: TurnChangedFile[] = [{ file: '/repo/zzz/src/a.ts', inTurnDiff: true }];
        const stats = parseTurnDiffStats([
            { file: 'src/a.ts', additions: 1, deletions: 0 },
            { file: 'zzz/src/a.ts', additions: 9, deletions: 2 },
        ]);
        expect(applyTurnDiffStats(files, stats)).toEqual([
            { file: '/repo/zzz/src/a.ts', additions: 9, deletions: 2, inTurnDiff: true },
        ]);
    });

    test('prefers an exact path over a longer candidate', () => {
        const files: TurnChangedFile[] = [{ file: 'src/a.ts', inTurnDiff: true }];
        const stats = parseTurnDiffStats([
            { file: 'pkg/src/a.ts', additions: 7, deletions: 0 },
            { file: 'src/a.ts', additions: 2, deletions: 1 },
        ]);
        expect(applyTurnDiffStats(files, stats)).toEqual([
            { file: 'src/a.ts', additions: 2, deletions: 1, inTurnDiff: true },
        ]);
    });

    test('does not attach an ambiguous shorter path', () => {
        const files: TurnChangedFile[] = [{ file: 'src/a.ts', inTurnDiff: true }];
        const stats = parseTurnDiffStats([
            { file: 'pkg-a/src/a.ts', additions: 1, deletions: 0 },
            { file: 'pkg-b/src/a.ts', additions: 2, deletions: 0 },
        ]);
        expect(applyTurnDiffStats(files, stats)).toBeUndefined();
    });

    test('matches Windows paths without regard to casing', () => {
        const files: TurnChangedFile[] = [{ file: 'C:\\Repo\\SRC\\A.TS', inTurnDiff: true }];
        const stats = parseTurnDiffStats([{ file: 'src/a.ts', additions: 4, deletions: 3 }]);
        expect(applyTurnDiffStats(files, stats)).toEqual([
            { file: 'C:\\Repo\\SRC\\A.TS', additions: 4, deletions: 3, inTurnDiff: true },
        ]);
    });
});

describe('createTurnDiffBackfill', () => {
    test('fills settled counts and points the indexes at the copy', async () => {
        const original = turnRecord('turn-1', [{ file: 'src/new-file.ts', inTurnDiff: true }]);
        const controller = createTurnDiffBackfill({
            fetchStats: async () => parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 12, deletions: 0 }]),
        });
        expect(controller.schedule('turn-1', 'session')).toBe(true);
        expect(controller.schedule('turn-1', 'session')).toBe(false);
        expect(controller.getState('turn-1')?.state).toBe('pending');
        await settle();

        const backfilled = controller.backfill(projection([original]));
        expect(backfilled.turns[0]).not.toBe(original);
        expect(backfilled.turns[0]?.changedFiles).toEqual([
            { file: 'src/new-file.ts', additions: 12, deletions: 0, inTurnDiff: true },
        ]);
        expect(backfilled.indexes.turnById.get('turn-1')).toBe(backfilled.turns[0]);
        expect(backfilled.indexes.turnById.get('turn-1')).not.toBe(original);
    });

    test('keeps lazy turn getters lazy when filling counts', async () => {
        const original = turnRecord('turn-lazy', [{ file: 'src/new-file.ts', inTurnDiff: true }]);
        let summaryReads = 0;
        Object.defineProperty(original, 'summary', {
            enumerable: true,
            configurable: true,
            get() {
                summaryReads += 1;
                return {};
            },
        });
        const controller = createTurnDiffBackfill({
            fetchStats: async () => parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 5, deletions: 1 }]),
        });
        controller.schedule('turn-lazy', 'session');
        await settle();

        const backfilled = controller.backfill(projection([original]));
        expect(backfilled.turns[0]).not.toBe(original);
        expect(summaryReads).toBe(0);
        expect(backfilled.turns[0]?.changedFiles?.[0]?.additions).toBe(5);
    });

    test('returns the same projection when no turn has settled backfill state', () => {
        const original = turnRecord('turn-2', [{ file: 'src/new-file.ts', inTurnDiff: true }]);
        const input = projection([original]);
        const controller = createTurnDiffBackfill();
        expect(controller.backfill(input)).toBe(input);
    });

    test('keeps a failed turn untouched instead of writing 0 counts', async () => {
        const original = turnRecord('turn-3', [{ file: 'src/new-file.ts', inTurnDiff: true }]);
        const controller = createTurnDiffBackfill({
            fetchStats: async () => {
                throw new Error('diff unavailable');
            },
        });
        controller.schedule('turn-3', 'session');
        await settle();

        expect(controller.getState('turn-3')?.state).toBe('failed');
        const result = controller.backfill(projection([original]));
        expect(result.turns[0]).toBe(original);
        expect(result.turns[0]?.changedFiles?.[0]?.additions).toBeUndefined();
    });

    test('reset drops settled entries and ignores in-flight completions', async () => {
        const resolvers: ((stats: Map<string, TurnDiffStats>) => void)[] = [];
        let calls = 0;
        const controller = createTurnDiffBackfill({
            fetchStats: () => {
                calls += 1;
                return new Promise((resolve) => {
                    resolvers.push(resolve);
                });
            },
        });
        const original = turnRecord('turn-reset', [{ file: 'src/new-file.ts', inTurnDiff: true }]);
        controller.schedule('turn-reset', 'session');
        expect(calls).toBe(1);

        controller.reset();
        resolvers[0]?.(parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 12, deletions: 0 }]));
        await settle();
        expect(controller.getState('turn-reset')).toBeUndefined();
        expect(controller.backfill(projection([original])).turns[0]).toBe(original);

        controller.schedule('turn-reset', 'session');
        expect(calls).toBe(2);
        expect(controller.getState('turn-reset')?.state).toBe('pending');
        resolvers[1]?.(parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 12, deletions: 0 }]));
        await settle();
        expect(controller.getState('turn-reset')?.state).toBe('done');
    });

    test('runs at most the configured number of requests and drains the queue', async () => {
        const started: string[] = [];
        const resolvers = new Map<string, (stats: Map<string, TurnDiffStats>) => void>();
        const controller = createTurnDiffBackfill({
            concurrency: 1,
            fetchStats: (_sessionId: string, turnId: string) => {
                started.push(turnId);
                return new Promise((resolve) => {
                    resolvers.set(turnId, resolve);
                });
            },
        });
        controller.schedule('turn-1', 'session');
        controller.schedule('turn-2', 'session');
        controller.schedule('turn-3', 'session');
        expect(started).toEqual(['turn-1']);

        resolvers.get('turn-1')?.(new Map());
        await settle();
        expect(started).toEqual(['turn-1', 'turn-2']);
        resolvers.get('turn-2')?.(new Map());
        await settle();
        expect(started).toEqual(['turn-1', 'turn-2', 'turn-3']);
        resolvers.get('turn-3')?.(new Map());
        await settle();
        expect(controller.getState('turn-3')?.state).toBe('done');
    });

    test('keeps backfill state independent between views', async () => {
        const stats = parseTurnDiffStats([{ file: 'src/new-file.ts', additions: 12, deletions: 0 }]);
        const viewA = createTurnDiffBackfill({ fetchStats: async () => stats });
        const viewB = createTurnDiffBackfill({ fetchStats: async () => stats });
        viewA.schedule('turn-shared', 'session');
        await settle();
        expect(viewA.getState('turn-shared')?.state).toBe('done');
        expect(viewB.getState('turn-shared')).toBeUndefined();

        viewA.reset();
        expect(viewA.getState('turn-shared')).toBeUndefined();
        viewB.schedule('turn-shared', 'session');
        await settle();
        expect(viewB.getState('turn-shared')?.state).toBe('done');
    });
});
