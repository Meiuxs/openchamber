import React from 'react';
import type { TurnChangedFile } from '../../../lib/turns/types';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { toAbsoluteFilePath } from '@/lib/path-utils';
import { useUIStore } from '@/stores/useUIStore';
import { canExpandChangedFile } from './turnFilePatchHelpers';
import { createTurnDiffRequestCache } from './turnFileDiffRequest';
import { TurnFileInlineDiff } from './turnFileInlineDiffPanel';

export const useOpenChangedFile = (effectiveDirectory: string | undefined) => {
    const runtime = React.useContext(RuntimeAPIContext);
    const mobileActions = useMobileAppActions();
    return React.useCallback((file: string) => {
        if (!effectiveDirectory) return;
        const absolutePath = toAbsoluteFilePath(effectiveDirectory, file);
        if (runtime?.runtime.isVSCode && runtime.editor) {
            void runtime.editor.openFile(absolutePath);
            return;
        }
        useUIStore.getState().openContextFile(effectiveDirectory, absolutePath);
        mobileActions?.openFiles();
    }, [effectiveDirectory, mobileActions, runtime]);
};

export const useChangedFileExpansion = ({
    isLatestTurn,
    turnId,
}: {
    isLatestTurn: boolean;
    turnId?: string;
}) => {
    const effectiveDirectory = useEffectiveDirectory();
    const [expandedFiles, setExpandedFiles] = React.useState<ReadonlySet<string>>(() => new Set());
    const inlineTurnId = isLatestTurn ? undefined : turnId;
    const turnDiffRequestCache = React.useMemo(createTurnDiffRequestCache, []);

    const toggleFile = React.useCallback((file: string) => {
        setExpandedFiles((previous) => {
            const next = new Set(previous);
            if (next.has(file)) next.delete(file);
            else next.add(file);
            return next;
        });
    }, []);

    const interactive = isLatestTurn || Boolean(turnId);
    const panelFor = React.useCallback((file: TurnChangedFile) => {
        if (!interactive || !expandedFiles.has(file.file) || !canExpandChangedFile(file, effectiveDirectory)) return null;
        return (
            <div key={file.file} className="flex w-full flex-col">
                <TurnFileInlineDiff file={file} turnId={inlineTurnId} requestCache={turnDiffRequestCache} />
            </div>
        );
    }, [effectiveDirectory, expandedFiles, inlineTurnId, interactive, turnDiffRequestCache]);

    return { inlineTurnId, expandedFiles, toggleFile, panelFor };
};
