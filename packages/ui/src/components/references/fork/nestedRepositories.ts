import * as React from 'react';

import { discoversNestedRepos } from '@/lib/nestedRepositories';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore, useNestedRepos } from '@/stores/useGitStore';

const NO_NESTED_DIRECTORIES: readonly string[] = [];
const NESTED_REPOSITORY_LIMIT = 12;

export function useNestedRepositoryDirectories(root: string | null, enabled: boolean): readonly string[] {
    const homeDirectory = useDirectoryStore((state) => state.homeDirectory);
    const ensureNestedRepos = useGitStore((state) => state.ensureNestedRepos);
    const searches = enabled && root !== null && discoversNestedRepos(root, homeDirectory);
    const repositories = useNestedRepos(searches ? root : null);
    React.useEffect(() => {
        if (searches && root && repositories === undefined) void ensureNestedRepos(root);
    }, [ensureNestedRepos, repositories, root, searches]);
    return React.useMemo(
        () => (searches && Array.isArray(repositories) ? repositories.slice(0, NESTED_REPOSITORY_LIMIT) : NO_NESTED_DIRECTORIES),
        [repositories, searches],
    );
}
