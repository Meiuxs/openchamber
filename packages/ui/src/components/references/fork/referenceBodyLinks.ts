import * as React from 'react';

import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { parseCodeReferences } from '@/lib/trackers/codeReferences';

export function useForkCodeReferences(content: string, linksDirectory: string | null | undefined): { directory: string } | null {
    const projectDirectory = useEffectiveDirectory();
    const directory = linksDirectory ?? projectDirectory ?? '';
    const references = React.useMemo(() => parseCodeReferences(content), [content]);
    return React.useMemo(() => (references && directory ? { directory } : null), [directory, references]);
}
