import type { SourceControlReadContext } from '@/lib/api/types';

import type { ReferencePickerSelection } from '../referencePickerItems';
import type { ReferenceResolveDeps } from '../resolveComposerReferences';

const sameReadLocation = (context: SourceControlReadContext, target: { provider: string; instance: string }): boolean => (
    context.provider === target.provider && context.instance === target.instance
);

export const readForkSelectionContext = (
    selection: Extract<ReferencePickerSelection, { source: 'repository' }>,
    deps: ReferenceResolveDeps,
): SourceControlReadContext | null | Promise<SourceControlReadContext | null> => {
    if (!selection.directory) return deps.context;
    if (deps.contextFor) return deps.contextFor(selection.directory);
    return deps.contextOf ? deps.contextOf(selection.directory) : deps.context;
};

export const readForkLinkContext = (
    target: { provider: string; instance: string },
    deps: ReferenceResolveDeps,
): SourceControlReadContext | null => {
    if (deps.context && sameReadLocation(deps.context, target)) return deps.context;
    return deps.contexts?.find((candidate) => sameReadLocation(candidate, target)) ?? null;
};
