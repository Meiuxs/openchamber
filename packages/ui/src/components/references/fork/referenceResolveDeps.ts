import * as React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { SourceControlReadContext } from '@/lib/api/types';
import { useSourceControlProviders } from '@/lib/source-control/providers/registry';
import { repositoryBindingOwner, useRepositoryBindings } from '@/lib/source-control/repository-binding';
import { readTrackerDescriptor } from '@/lib/trackers/registry';

import { firstByOrder, readTrackerItemDetail, useRepositoryFolderReadContexts, useRepositoryReadContext } from '../referenceSources';
import type { ReferenceResolveDeps } from '../resolveComposerReferences';
import { useNestedRepositoryDirectories } from './nestedRepositories';

const readLocationKey = (context: SourceControlReadContext): string => `${context.provider}\n${context.instance}`;

export function useForkReferenceResolveDeps(folders: readonly string[]) {
    const { sourceControl, trackers } = useRuntimeAPIs();
    const descriptors = useSourceControlProviders();
    const primaryRoot = folders[0] ?? null;
    const repositoryContext = useRepositoryReadContext(primaryRoot);
    const primary = repositoryContext && repositoryContext !== 'missing' ? repositoryContext : null;
    const nestedDirectories = useNestedRepositoryDirectories(primaryRoot, repositoryContext === 'missing');
    const nestedBindings = useRepositoryBindings(nestedDirectories, sourceControl);
    const folderContexts = useRepositoryFolderReadContexts(folders);
    const known = React.useMemo(() => {
        const found: Array<{ directory: string; context: SourceControlReadContext }> = [];
        const seen = new Set<string>();
        const push = (directory: string | null | undefined, context: SourceControlReadContext | 'missing' | null) => {
            if (!context || typeof context !== 'object' || !directory) return;
            const key = `${directory}\n${readLocationKey(context)}`;
            if (seen.has(key)) return;
            seen.add(key);
            found.push({ directory, context });
        };
        for (const entry of folderContexts) push(entry.directory, entry.context);
        push(primaryRoot, primary);
        for (const binding of nestedBindings) {
            for (const context of binding.contexts) push(context.directory, context);
        }
        return found;
    }, [folderContexts, nestedBindings, primary, primaryRoot]);
    const contexts = React.useMemo(() => {
        const found: SourceControlReadContext[] = [];
        const seen = new Set<string>();
        for (const { context } of known) {
            const key = readLocationKey(context);
            if (seen.has(key)) continue;
            seen.add(key);
            found.push(context);
        }
        return found;
    }, [known]);
    const contextFor = React.useCallback(async (target: string) => {
        const held = known.find((entry) => entry.directory === target)?.context;
        if (held) return held;
        const state = await repositoryBindingOwner.read(repositoryBindingOwner.scope(target), sourceControl);
        return firstByOrder(state.contexts, descriptors);
    }, [descriptors, known, sourceControl]);
    const deps = React.useMemo((): ReferenceResolveDeps => ({
        sourceControl,
        context: primary ?? contexts[0] ?? null,
        contexts,
        contextFor,
        contextOf: (directory) => known.find((entry) => entry.directory === directory)?.context ?? null,
        readTrackerDetail: (provider, itemId, containerId, instance) => (trackers
            ? readTrackerItemDetail(trackers, provider, itemId, containerId, instance)
            : Promise.reject(new Error('Trackers are not available here'))),
        trackerName: (provider) => readTrackerDescriptor(provider).name,
    }), [contextFor, contexts, known, primary, sourceControl, trackers]);
    return { deps, contexts, folderContexts: known };
}
