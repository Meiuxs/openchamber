import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { DiffCount } from '@/components/ui/diff-count';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useKeepFocusedElementInView } from '@/hooks/useKeepFocusedElementInView';
import { useI18n } from '@/lib/i18n';
import { hasTextSelectionInside } from '@/lib/textSelection';
import type { TurnChangedFile } from '../../../lib/turns/types';
import { useChatSessionSelection } from '../../../chatColumnSession';
import { useOpenTurnDiff } from '../../useOpenTurnDiff';
import { CHANGED_FILE_CHIP_LIMIT, getDisplayFileName } from '../changedFileChip';
import {
    canExpandChangedFile, ChangedFileExpandToggle, useChangedFileExpansion, useOpenChangedFile,
} from './turnFileInlineDiff';
import {
    CHANGED_FILES_CARD_CLASS_NAME, CHANGED_FILES_HEADER_CLASS_NAME, CHANGED_FILES_HEADER_LABEL_CLASS_NAME,
    CHANGED_FILES_MORE_CLASS_NAME, CHANGED_FILES_MORE_ICON_WRAP_CLASS_NAME, CHANGED_FILES_ROWS_CLASS_NAME,
    CHANGED_FILE_ROW_BUTTON_CLASS_NAME, CHANGED_FILE_ROW_CLASS_NAME, CHANGED_FILE_ROW_COUNTS_CLASS_NAME,
    CHANGED_FILE_ROW_NAME_CLASS_NAME, CHANGED_FILE_ROW_STATIC_CLASS_NAME, CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME,
    changedFilesHeaderKey, changedFilesTotals,
} from './changedFilesCardParts';

const ChangedFileRowContent = ({ file }: { file: TurnChangedFile }) => (
    <>
        <FileTypeIcon filePath={file.file} className="h-3.5 w-3.5 flex-shrink-0" />
        <span className={CHANGED_FILE_ROW_NAME_CLASS_NAME} title={file.file}>{getDisplayFileName(file.file)}</span>
        {file.additions !== undefined && file.deletions !== undefined ? (
            <DiffCount added={file.additions} removed={file.deletions} className={CHANGED_FILE_ROW_COUNTS_CLASS_NAME} />
        ) : null}
    </>
);

const ChangedFileRow = ({
    file,
    interactive,
    toggleColumn,
    expanded,
    inlineTurnId,
    onToggle,
}: {
    file: TurnChangedFile;
    interactive: boolean;
    toggleColumn: boolean;
    expanded: boolean;
    inlineTurnId?: string;
    onToggle: (file: string) => void;
}) => {
    const { t } = useI18n();
    const effectiveDirectory = useEffectiveDirectory();
    const { sessionId } = useChatSessionSelection();
    const openTurnDiff = useOpenTurnDiff();
    const openFile = useOpenChangedFile(effectiveDirectory);

    if (!interactive || file.inTurnDiff === false) {
        return (
            <span className={CHANGED_FILE_ROW_CLASS_NAME} title={file.file}>
                {toggleColumn ? <span className={CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME} aria-hidden="true" /> : null}
                <span className={CHANGED_FILE_ROW_STATIC_CLASS_NAME}>
                    <ChangedFileRowContent file={file} />
                </span>
            </span>
        );
    }

    const expandable = canExpandChangedFile(file, effectiveDirectory);
    return (
        <div className={CHANGED_FILE_ROW_CLASS_NAME}>
            {expandable ? (
                <ChangedFileExpandToggle file={file} expanded={expanded} onToggle={onToggle} />
            ) : toggleColumn ? (
                <span className={CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME} aria-hidden="true" />
            ) : null}
            <button
                type="button"
                className={CHANGED_FILE_ROW_BUTTON_CLASS_NAME}
                aria-label={t('chat.changedFiles.actions.openFileTitle', { path: file.file })}
                title={file.file}
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (hasTextSelectionInside(event.currentTarget)) return;
                    if (expandable) {
                        openTurnDiff({ directory: effectiveDirectory ?? null, file: file.file, sessionId, turnId: inlineTurnId });
                        return;
                    }
                    openFile(file.file);
                }}
            >
                <ChangedFileRowContent file={file} />
            </button>
        </div>
    );
};

const ChangedFilesMoreRow = ({ expanded, hiddenCount, onToggle }: {
    expanded: boolean;
    hiddenCount: number;
    onToggle: () => void;
}) => {
    const { t } = useI18n();
    const toggleRef = React.useRef<HTMLButtonElement>(null);
    useKeepFocusedElementInView(toggleRef, !expanded);
    const label = expanded
        ? t('chat.changedFiles.actions.showFewer')
        : t('chat.changedFiles.actions.otherFiles', { count: hiddenCount });
    return (
        <HoverTooltip label={label}>
            <button
                ref={toggleRef}
                type="button"
                data-changed-files-more=""
                className={CHANGED_FILES_MORE_CLASS_NAME}
                aria-expanded={expanded}
                aria-label={label}
                onClick={(event) => {
                    event.stopPropagation();
                    onToggle();
                }}
            >
                {expanded ? (
                    <span className={CHANGED_FILES_MORE_ICON_WRAP_CLASS_NAME}>
                        <Icon name="arrow-up-s" className="size-3.5" />
                    </span>
                ) : `+${hiddenCount}`}
            </button>
        </HoverTooltip>
    );
};

export const TurnChangedFilesCard = React.memo(({
    files,
    turnId,
    isLatestTurn,
}: {
    files?: TurnChangedFile[];
    turnId?: string;
    isLatestTurn: boolean;
}) => {
    const { t } = useI18n();
    const effectiveDirectory = useEffectiveDirectory();
    const [expanded, setExpanded] = React.useState(false);
    const { inlineTurnId, expandedFiles, toggleFile, panelFor } = useChangedFileExpansion({ isLatestTurn, turnId });

    if (!files || files.length === 0) return null;

    const interactive = isLatestTurn || Boolean(turnId);
    const hiddenCount = files.length - CHANGED_FILE_CHIP_LIMIT;
    const visibleFiles = expanded || hiddenCount <= 0 ? files : files.slice(0, CHANGED_FILE_CHIP_LIMIT);
    const toggleColumn = interactive
        && files.some((file) => file.inTurnDiff !== false && canExpandChangedFile(file, effectiveDirectory));
    const totals = changedFilesTotals(files);
    return (
        <div className={CHANGED_FILES_CARD_CLASS_NAME}>
            <div className={CHANGED_FILES_HEADER_CLASS_NAME}>
                <span className={CHANGED_FILES_HEADER_LABEL_CLASS_NAME}>
                    {t(changedFilesHeaderKey(files.length), { count: files.length })}
                </span>
                {totals ? (
                    <DiffCount added={totals.added} removed={totals.removed} hideZero className={CHANGED_FILE_ROW_COUNTS_CLASS_NAME} />
                ) : null}
            </div>
            <div className={CHANGED_FILES_ROWS_CLASS_NAME}>
                {visibleFiles.map((file) => (
                    <React.Fragment key={file.file}>
                        <ChangedFileRow
                            file={file}
                            interactive={interactive}
                            toggleColumn={toggleColumn}
                            expanded={expandedFiles.has(file.file)}
                            inlineTurnId={inlineTurnId}
                            onToggle={toggleFile}
                        />
                        {panelFor(file)}
                    </React.Fragment>
                ))}
                {hiddenCount > 0 ? (
                    <ChangedFilesMoreRow
                        expanded={expanded}
                        hiddenCount={hiddenCount}
                        onToggle={() => setExpanded((value) => !value)}
                    />
                ) : null}
            </div>
        </div>
    );
});
