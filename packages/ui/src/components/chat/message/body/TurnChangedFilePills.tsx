import React from 'react';
import type { TurnChangedFile } from '../../lib/turns/types';
import { TurnChangedFilesCard } from './fork/changedFilesCard';

export const TurnChangedFilePills = React.memo(({ files, turnId, isLatestTurn }: {
    files?: TurnChangedFile[];
    turnId?: string;
    isLatestTurn: boolean;
}) => (
    <TurnChangedFilesCard files={files} turnId={turnId} isLatestTurn={isLatestTurn} />
));
