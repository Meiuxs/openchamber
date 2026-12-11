import type { TurnChangedFile } from '../../../lib/turns/types';
import { isFilePathWithinDirectory, toAbsoluteFilePath } from '@/lib/path-utils';

const MAX_ADDED_FILE_DIFF_CHARS = 400_000;

export const addedFilePatch = (path: string, content: string): string | null => {
    if (content.length > MAX_ADDED_FILE_DIFF_CHARS || content.includes('\0')) return null;
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return [
        '--- /dev/null',
        `+++ b/${path.replace(/\\/g, '/')}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((line) => `+${line}`),
        '',
    ].join('\n');
};

export const normalizeToolPatch = (patch: string): string => {
    if (patch.startsWith('diff --git') || patch.startsWith('--- ')) return patch;
    const lines = patch.split('\n');
    const header = lines.findIndex((line) => line.startsWith('--- '));
    return header > 0 ? lines.slice(header).join('\n') : patch;
};

export const isWithinSession = (file: string, directory: string | undefined): boolean => (
    !directory || isFilePathWithinDirectory(toAbsoluteFilePath(directory, file), directory)
);

export const directoryOf = (absolute: string): string | undefined => {
    const normalized = absolute.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    if (index <= 0) return undefined;
    const directory = normalized.slice(0, index);
    return /^[A-Za-z]:$/.test(directory) ? `${directory}/` : directory;
};

export const canExpandChangedFile = (file: TurnChangedFile, directory: string | undefined): boolean => {
    if (file.inTurnDiff === false) return false;
    if (file.patch) return true;
    return isWithinSession(file.file, directory);
};
