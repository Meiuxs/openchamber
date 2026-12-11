export function markForkDiffUnavailable<T extends { diffUnavailable?: boolean }>(detail: T, unavailable: boolean | undefined): T {
    if (unavailable) detail.diffUnavailable = true;
    return detail;
}
