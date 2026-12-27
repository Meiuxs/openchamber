/**
 * Diff-path matching shared by the changed-file rows and the turn-diff
 * backfill: entries are project-root relative while displayed paths may
 * carry a leading "./" or separators of either kind. A suffix match keeps
 * delegated edits under a nested prefix comparable, but the most specific
 * suffix wins and an ambiguous shorter path matches nothing.
 */
export const normalizeDiffPath = (path: string): string =>
    path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

const isWindowsDiffPath = (path: string): boolean => (
    /^[A-Za-z]:\//.test(path) || path.startsWith('//')
);

const matchKey = (path: string, foldCase: boolean): string => (
    foldCase ? path.toLowerCase() : path
);

export const selectDiffPathMatch = <T>(
    target: string,
    candidates: Iterable<T>,
    pathOf: (candidate: T) => string | undefined,
): T | undefined => {
    const normalizedTarget = normalizeDiffPath(target);
    if (!normalizedTarget) return undefined;
    const targetIsWindows = isWindowsDiffPath(normalizedTarget);
    let suffixMatch: { candidate: T; length: number } | undefined;
    let extendedMatch: { candidate: T; key: string } | undefined;
    let extendedAmbiguous = false;
    for (const candidate of candidates) {
        const rawPath = pathOf(candidate);
        if (!rawPath) continue;
        const normalizedCandidate = normalizeDiffPath(rawPath);
        if (!normalizedCandidate) continue;
        const foldCase = targetIsWindows || isWindowsDiffPath(normalizedCandidate);
        const targetKey = matchKey(normalizedTarget, foldCase);
        const candidateKey = matchKey(normalizedCandidate, foldCase);
        if (candidateKey === targetKey) return candidate;
        if (targetKey.endsWith(`/${candidateKey}`)) {
            if (!suffixMatch || candidateKey.length > suffixMatch.length) {
                suffixMatch = { candidate, length: candidateKey.length };
            }
            continue;
        }
        if (!candidateKey.endsWith(`/${targetKey}`)) continue;
        if (!extendedMatch) {
            extendedMatch = { candidate, key: candidateKey };
        } else if (extendedMatch.key !== candidateKey) {
            extendedAmbiguous = true;
        }
    }
    if (suffixMatch) return suffixMatch.candidate;
    return extendedMatch && !extendedAmbiguous ? extendedMatch.candidate : undefined;
};
