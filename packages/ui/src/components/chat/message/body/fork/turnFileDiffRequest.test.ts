import { describe, expect, test } from 'bun:test';
import { createTurnDiffRequestCache, type TurnFileDiff } from './turnFileDiffRequest';

describe('createTurnDiffRequestCache', () => {
    test('shares one request between files of the same turn and refetches for another key', async () => {
        const cache = createTurnDiffRequestCache();
        let calls = 0;
        const diffs: TurnFileDiff[] = [{ file: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' }];
        const load = () => {
            calls += 1;
            return Promise.resolve(diffs);
        };

        const first = cache.load('session:turn-1', load);
        const second = cache.load('session:turn-1', load);
        expect(second).toBe(first);
        expect(await first).toBe(diffs);
        expect(calls).toBe(1);

        await cache.load('session:turn-2', load);
        expect(calls).toBe(2);
    });

    test('drops a failed request so a later expansion retries', async () => {
        const cache = createTurnDiffRequestCache();
        let calls = 0;
        const failure = cache.load('session:turn-1', () => {
            calls += 1;
            return Promise.reject(new Error('unavailable'));
        });
        let reason: unknown;
        try {
            await failure;
        } catch (error) {
            reason = error;
        }
        expect(reason).toBeInstanceOf(Error);
        expect(reason).toMatchObject({ message: 'unavailable' });

        const retried = await cache.load('session:turn-1', () => {
            calls += 1;
            return Promise.resolve([]);
        });
        expect(retried).toEqual([]);
        expect(calls).toBe(2);
    });

    test('clear forces the next expansion to request again', async () => {
        const cache = createTurnDiffRequestCache();
        let calls = 0;
        const load = () => {
            calls += 1;
            return Promise.resolve([]);
        };
        await cache.load('session:turn-1', load);
        cache.clear();
        await cache.load('session:turn-1', load);
        expect(calls).toBe(2);
    });
});
