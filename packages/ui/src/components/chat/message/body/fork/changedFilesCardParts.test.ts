import { describe, expect, test } from 'bun:test';
import { changedFilesTotals } from './changedFilesCardParts';

describe('changedFilesTotals', () => {
    test('sums every file once all counts are known', () => {
        expect(changedFilesTotals([
            { file: 'src/a.ts', additions: 2, deletions: 1 },
            { file: 'src/b.ts', additions: 3, deletions: 0 },
        ])).toEqual({ added: 5, removed: 1 });
    });

    test('hides the total when any file lacks counts', () => {
        expect(changedFilesTotals([
            { file: 'src/a.ts', additions: 2, deletions: 1 },
            { file: 'src/b.ts' },
        ])).toBeNull();
    });

    test('hides a zero total', () => {
        expect(changedFilesTotals([
            { file: 'src/a.ts', additions: 0, deletions: 0 },
        ])).toBeNull();
    });
});
