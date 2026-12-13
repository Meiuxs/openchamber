import type { TurnChangedFile } from '../../../lib/turns/types';

export const CHANGED_FILES_CARD_CLASS_NAME = 'oc-tile flex w-full flex-col rounded-lg p-1';
export const CHANGED_FILES_HEADER_CLASS_NAME = 'flex items-center gap-x-2 px-1.5 py-1 typography-meta text-muted-foreground';
export const CHANGED_FILES_HEADER_LABEL_CLASS_NAME = 'min-w-0 flex-1 truncate';
export const CHANGED_FILES_ROWS_CLASS_NAME = 'flex flex-col gap-0.5';
export const CHANGED_FILE_ROW_CLASS_NAME = 'flex items-center gap-1';
export const CHANGED_FILE_ROW_STATIC_CLASS_NAME = 'flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground';
export const CHANGED_FILE_ROW_BUTTON_CLASS_NAME = 'oc-tile-hover flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]';
export const CHANGED_FILE_ROW_NAME_CLASS_NAME = 'min-w-0 flex-1 truncate text-start text-foreground/80';
export const CHANGED_FILE_ROW_COUNTS_CLASS_NAME = 'typography-meta';
export const CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME = 'size-7 shrink-0 md:size-6';
export const CHANGED_FILES_MORE_CLASS_NAME = 'oc-tile-hover flex h-8 w-full cursor-pointer items-center justify-center rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]';
export const CHANGED_FILES_MORE_ICON_WRAP_CLASS_NAME = 'inline-flex h-[round(1.35em,1px)] items-center';

type ChangedFilesHeaderKey = 'chat.changedFiles.headerSingle' | 'chat.changedFiles.headerPlural';

export const changedFilesHeaderKey = (count: number): ChangedFilesHeaderKey => (
    count === 1 ? 'chat.changedFiles.headerSingle' : 'chat.changedFiles.headerPlural'
);

export const changedFilesTotals = (files: readonly TurnChangedFile[]): { added: number; removed: number } | null => {
    let added = 0;
    let removed = 0;
    let counted = false;
    for (const file of files) {
        if (file.additions === undefined || file.deletions === undefined) continue;
        added += file.additions;
        removed += file.deletions;
        counted = true;
    }
    return counted && (added > 0 || removed > 0) ? { added, removed } : null;
};
