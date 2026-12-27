import React from 'react';
import { createTurnDiffBackfill, type TurnDiffBackfill } from '@/components/chat/lib/turns/turnDiffBackfill';
import type { TurnProjectionResult } from '@/components/chat/lib/turns/types';

interface UseTurnDiffBackfillOptions {
    sessionKey?: string;
    showTurnChangedFiles: boolean;
    directory?: string;
}

export const useTurnDiffBackfill = (
    baseProjection: TurnProjectionResult,
    options: UseTurnDiffBackfillOptions,
): TurnProjectionResult => {
    const [, bumpVersion] = React.useReducer((value: number) => value + 1, 0);
    const controllerRef = React.useRef<TurnDiffBackfill | null>(null);
    if (!controllerRef.current) {
        controllerRef.current = createTurnDiffBackfill({ onSettled: () => bumpVersion() });
    }
    const controller = controllerRef.current;
    const previousSessionKeyRef = React.useRef(options.sessionKey);
    const previousShowTurnChangedFilesRef = React.useRef(options.showTurnChangedFiles);

    if (
        previousSessionKeyRef.current !== options.sessionKey
        || previousShowTurnChangedFilesRef.current !== options.showTurnChangedFiles
    ) {
        previousSessionKeyRef.current = options.sessionKey;
        previousShowTurnChangedFilesRef.current = options.showTurnChangedFiles;
        controller.reset();
    }

    React.useEffect(() => () => controller.reset(), [controller]);

    React.useEffect(() => {
        const sessionId = options.sessionKey;
        if (!options.showTurnChangedFiles || !sessionId) return;
        for (const turn of baseProjection.turns) {
            if (turn.stream.isStreaming) continue;
            if (controller.getState(turn.turnId)) continue;
            const files = turn.changedFiles;
            if (!files || !files.some((file) => file.additions === undefined)) continue;
            controller.schedule(turn.turnId, sessionId, options.directory);
        }
    }, [baseProjection, controller, options.directory, options.sessionKey, options.showTurnChangedFiles]);

    return controller.backfill(baseProjection);
};
