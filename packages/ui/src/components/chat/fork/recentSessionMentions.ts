import type { Session } from '@/lib/opencode/model';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';

const isInsideProject = (directory: string | null, root: string): boolean => (
    directory !== null && (directory === root || directory.startsWith(`${root}/`))
);

export const recentSessionMentions = (
    candidates: readonly Session[],
    projectRoot: string | null,
    limit: number,
): Session[] => {
    if (!projectRoot) return candidates.slice(0, limit);
    const inProject = candidates.filter((session) => isInsideProject(resolveGlobalSessionDirectory(session), projectRoot));
    const elsewhere = candidates.filter((session) => !isInsideProject(resolveGlobalSessionDirectory(session), projectRoot));
    return [...inProject, ...elsewhere].slice(0, limit);
};
