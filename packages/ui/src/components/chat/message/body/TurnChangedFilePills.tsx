import React from 'react';
import type { TurnChangedFile } from '../../lib/turns/types';
import { cn } from '@/lib/utils';
import { useChatSessionSelection } from '../../chatColumnSession';
import { useOpenTurnDiff } from '../useOpenTurnDiff';
import { Icon } from '@/components/icon/Icon';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { useI18n } from '@/lib/i18n';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useKeepFocusedElementInView } from '@/hooks/useKeepFocusedElementInView';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { getGitDiff } from '@/lib/gitDiffApi';
import { opencodeClient } from '@/lib/opencode/client';
import { isFilePathWithinDirectory, toAbsoluteFilePath } from '@/lib/path-utils';
import { useUIStore } from '@/stores/useUIStore';
import { hasTextSelectionInside } from '@/lib/textSelection';
import { DiffCount } from '@/components/ui/diff-count';
import { DEFAULT_CONTEXT_DIFF_LINES } from '@/components/views/diffView/diffContextLines';
import { PlainDiffFallback } from '../parts/PlainDiffFallback';
import { dispatchRowExpand } from '../../lib/scroll/timelineScrollIntent';
import { diffPathsMatch } from '../../lib/turns/diffPaths';
import { chooseTurnFilePatch } from '../../lib/turns/turnFilePatch';
import {
    getDisplayFileName, CHANGED_FILE_CHIP_BUTTON_CLASS_NAME, CHANGED_FILE_CHIP_CLASS_NAME,
    CHANGED_FILE_CHIP_HOVER_CLASS_NAME, CHANGED_FILE_CHIP_LIMIT, CHANGED_FILE_CHIP_STYLE,
} from './changedFileChip';

const InlineTurnDiff = React.lazy(() =>
    import('../parts/ToolPartDiffPreview').then((module) => ({ default: module.default })),
);

type TurnFileDiff = { file: string; patch: string };

type InlineDiffState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; patch: string }
    | { status: 'error'; message: string };

// The patch is parsed and syntax-highlighted in the transcript, so a huge file
// stays an error rather than locking the row.
const MAX_ADDED_FILE_DIFF_CHARS = 400_000;

const addedFilePatch = (path: string, content: string): string | null => {
    if (content.length > MAX_ADDED_FILE_DIFF_CHARS || content.includes('\0')) return null;
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return [
        '--- /dev/null',
        `+++ b/${path.replace(/\\/g, '/')}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((line) => `+${line}`),
        '',
    ].join('\n');
};

const normalizeToolPatch = (patch: string): string => {
    if (patch.startsWith('diff --git') || patch.startsWith('--- ')) return patch;
    const lines = patch.split('\n');
    const header = lines.findIndex((line) => line.startsWith('--- '));
    return header > 0 ? lines.slice(header).join('\n') : patch;
};

const isWithinSession = (file: string, directory: string | undefined): boolean => (
    !directory || isFilePathWithinDirectory(toAbsoluteFilePath(directory, file), directory)
);

const directoryOf = (absolute: string): string | undefined => {
    const normalized = absolute.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    if (index <= 0) return undefined;
    const directory = normalized.slice(0, index);
    return /^[A-Za-z]:$/.test(directory) ? `${directory}/` : directory;
};

export const canExpandChangedFile = (file: TurnChangedFile, directory: string | undefined): boolean => {
    if (file.inTurnDiff === false) return false;
    if (file.patch) return true;
    return isWithinSession(file.file, directory);
};

const TurnChangedFileChipContent = React.memo(({ file, interactive = false }: { file: TurnChangedFile; interactive?: boolean }) => (
    <span
        className={cn(CHANGED_FILE_CHIP_CLASS_NAME, interactive && CHANGED_FILE_CHIP_HOVER_CLASS_NAME)}
        style={CHANGED_FILE_CHIP_STYLE}
    >
        <FileTypeIcon filePath={file.file} className="h-3.5 w-3.5 flex-shrink-0" />
        <span className="max-w-52 truncate text-foreground/80" title={file.file}>{getDisplayFileName(file.file)}</span>
        {file.additions !== undefined && file.deletions !== undefined ? (
            <DiffCount added={file.additions} removed={file.deletions} className="typography-meta" />
        ) : null}
    </span>
));

const TurnChangedFilePillButton = React.memo(({
    file,
    onOpen,
}: {
    file: TurnChangedFile;
    onOpen: (file: string) => void;
}) => {
    const { t } = useI18n();
    return (
        <button
            type="button"
            className={CHANGED_FILE_CHIP_BUTTON_CLASS_NAME}
            aria-label={t('chat.changedFiles.actions.openFileTitle', { path: file.file })}
            title={file.file}
            onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (hasTextSelectionInside(event.currentTarget)) return;
                onOpen(file.file);
            }}
        >
            <TurnChangedFileChipContent file={file} interactive />
        </button>
    );
});

const ChangedFileExpandToggle = React.memo(({ file, expanded, onToggle }: {
    file: TurnChangedFile;
    expanded: boolean;
    onToggle: (file: string) => void;
}) => {
    const { t } = useI18n();
    const label = expanded
        ? t('chat.changedFiles.actions.collapse', { path: file.file })
        : t('chat.changedFiles.actions.expand', { path: file.file });
    return (
        <button
            type="button"
            data-changed-file-expand=""
            className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground md:size-6"
            aria-label={label}
            aria-expanded={expanded}
            title={label}
            onClick={(event) => {
                event.stopPropagation();
                if (!expanded) dispatchRowExpand(event.currentTarget);
                onToggle(file.file);
            }}
        >
            <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3.5" />
        </button>
    );
});

const StaticTurnChangedFilePills = React.memo(({ files }: { files: TurnChangedFile[] }) => (
    <>
        {files.map((file) => (
            <span key={file.file} className="inline-flex h-8 max-w-full items-center" title={file.file}>
                <TurnChangedFileChipContent file={file} />
            </span>
        ))}
    </>
));

const InteractiveTurnChangedFilePills = React.memo(({
    files,
    turnId,
    expandedFiles,
    onToggle,
}: {
    files: TurnChangedFile[];
    turnId?: string;
    expandedFiles: ReadonlySet<string>;
    onToggle: (file: string) => void;
}) => {
    const effectiveDirectory = useEffectiveDirectory();
    const { sessionId } = useChatSessionSelection();
    const openFileTurnDiff = useOpenTurnDiff();
    const runtime = React.useContext(RuntimeAPIContext);
    const mobileActions = useMobileAppActions();

    const openTurnDiff = React.useCallback((file: string) => {
        openFileTurnDiff({ directory: effectiveDirectory ?? null, file, sessionId, turnId });
    }, [effectiveDirectory, openFileTurnDiff, sessionId, turnId]);

    const openFile = React.useCallback((file: string) => {
        if (!effectiveDirectory) return;
        const absolutePath = toAbsoluteFilePath(effectiveDirectory, file);
        if (runtime?.runtime.isVSCode && runtime.editor) {
            void runtime.editor.openFile(absolutePath);
            return;
        }
        useUIStore.getState().openContextFile(effectiveDirectory, absolutePath);
        mobileActions?.openFiles();
    }, [effectiveDirectory, mobileActions, runtime]);

    return (
        <>
            {files.map((file) => {
                if (file.inTurnDiff === false) {
                    return (
                        <span key={file.file} className="inline-flex h-8 max-w-full items-center" title={file.file}>
                            <TurnChangedFileChipContent file={file} />
                        </span>
                    );
                }
                const expandable = canExpandChangedFile(file, effectiveDirectory);
                return (
                    <span key={file.file} className="inline-flex h-8 max-w-full items-center">
                        {expandable ? (
                            <ChangedFileExpandToggle file={file} expanded={expandedFiles.has(file.file)} onToggle={onToggle} />
                        ) : null}
                        <TurnChangedFilePillButton file={file} onOpen={expandable ? openTurnDiff : openFile} />
                    </span>
                );
            })}
        </>
    );
});

function ChangedFileOverflow({ expanded, hiddenCount, onToggle }: { expanded: boolean; hiddenCount: number; onToggle: () => void }) {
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
                    className={CHANGED_FILE_CHIP_BUTTON_CLASS_NAME}
                    aria-expanded={expanded}
                    aria-label={label}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggle();
                    }}
                >
                    <span className={cn(CHANGED_FILE_CHIP_CLASS_NAME, CHANGED_FILE_CHIP_HOVER_CLASS_NAME)} style={CHANGED_FILE_CHIP_STYLE}>
                        {expanded ? (
                            <span className="inline-flex h-[round(1.35em,1px)] items-center">
                                <Icon name="arrow-up-s" className="h-3.5 w-3.5" />
                            </span>
                        ) : `+${hiddenCount}`}
                    </span>
                </button>
            </HoverTooltip>
    );
}

/**
 * One changed file's diff, fetched on demand and rendered inline under the
 * chip row. Shared by the React footer and the native footer's island so both
 * show the same loading, error, and fallback states.
 */
export const TurnFileInlineDiff = React.memo(({ file, turnId }: { file: TurnChangedFile; turnId?: string }) => {
    const { t } = useI18n();
    const effectiveDirectory = useEffectiveDirectory();
    const { sessionId } = useChatSessionSelection();
    const runtime = React.useContext(RuntimeAPIContext);
    const [diff, setDiff] = React.useState<InlineDiffState>({ status: 'loading' });
    const turnDiffRequest = React.useRef<{ key: string; promise: Promise<TurnFileDiff[]> } | null>(null);
    const cachedPatch = React.useRef<string | undefined>(undefined);

    React.useEffect(() => {
        let active = true;
        if (cachedPatch.current) {
            setDiff({ status: 'ready', patch: cachedPatch.current });
            return () => { active = false; };
        }
        setDiff({ status: 'loading' });
        const load = async (): Promise<string> => {
            const path = file.file;
            const inSession = isWithinSession(path, effectiveDirectory);
            if (!inSession && file.patch) return normalizeToolPatch(file.patch);
            if (!sessionId) {
                if (file.patch) return normalizeToolPatch(file.patch);
                throw new Error(t('diffView.state.failedToLoadDiff'));
            }
            const key = JSON.stringify([sessionId, effectiveDirectory, turnId]);
            if (!turnDiffRequest.current || turnDiffRequest.current.key !== key) {
                turnDiffRequest.current = {
                    key,
                    // Hunk context, not the whole file: the row shows the changed
                    // fragments the way a tool diff does.
                    promise: opencodeClient.getSessionTurnDiff(sessionId, { directory: effectiveDirectory, from: turnId, context: DEFAULT_CONTEXT_DIFF_LINES }),
                };
            }
            let diffs: TurnFileDiff[] | null = null;
            try {
                diffs = await turnDiffRequest.current.promise;
            } catch {
                if (turnDiffRequest.current?.key === key) turnDiffRequest.current = null;
            }
            const entry = diffs?.find((candidate) => diffPathsMatch(candidate.file, path));
            // The snapshot is a Git view of the turn: for a file Git does not
            // track it can describe the whole file as new. The tool's patch keeps
            // the row's counts and the expanded diff in agreement.
            const chosen = chooseTurnFilePatch(file, entry?.patch);
            if (chosen) return chosen === file.patch ? normalizeToolPatch(chosen) : chosen;
            if (effectiveDirectory) {
                const workingTree = await getGitDiff(effectiveDirectory, { path, contextLines: DEFAULT_CONTEXT_DIFF_LINES }).catch(() => null);
                if (workingTree?.diff.trim()) return workingTree.diff;
                const absolute = toAbsoluteFilePath(effectiveDirectory, path);
                const fileDirectory = directoryOf(absolute);
                if (fileDirectory && fileDirectory !== effectiveDirectory.replace(/\\/g, '/').replace(/\/+$/, '')) {
                    const nested = await getGitDiff(fileDirectory, { path: absolute, contextLines: DEFAULT_CONTEXT_DIFF_LINES }).catch(() => null);
                    if (nested?.diff.trim()) return nested.diff;
                }
            }
            // A session can sit outside any Git repository (its location is a plain
            // directory of projects): snapshots record no diff and no working-tree
            // diff exists. Read the file itself and show what the tool wrote as an
            // added-file diff, which beats failing the row.
            try {
                if (inSession && runtime?.files?.readFile) {
                    const absolute = effectiveDirectory ? toAbsoluteFilePath(effectiveDirectory, path) : path;
                    const contents = await runtime.files.readFile(absolute, { directory: effectiveDirectory ?? undefined });
                    const patch = addedFilePatch(path, contents.content);
                    if (patch) return patch;
                }
            } catch {
                // Unreadable or unsupported: the row keeps its error state.
            }
            throw new Error(t('diffView.state.failedToLoadDiff'));
        };
        void load()
            .then((patch) => {
                if (!active) return;
                cachedPatch.current = patch;
                setDiff({ status: 'ready', patch });
            })
            .catch(() => {
                if (active) setDiff({ status: 'error', message: t('diffView.state.failedToLoadDiff') });
            });
        return () => { active = false; };
    }, [effectiveDirectory, file, runtime, sessionId, t, turnId]);

    return (
        <div data-turn-inline-diff={diff.status} className={cn('oc-tile-inset mt-1 rounded-md', diff.status === 'ready' && 'p-1')}>
            {diff.status === 'loading' ? (
                <div className="flex items-center gap-2 px-3 py-2 typography-meta text-muted-foreground">
                    <Icon name="loader-4" className="size-3.5 animate-spin" />
                    {t('diffView.state.loadingDiff')}
                </div>
            ) : null}
            {diff.status === 'error' ? (
                <div className="px-3 py-2 typography-meta text-[var(--status-error-text)]">{diff.message}</div>
            ) : null}
            {diff.status === 'ready' ? (
                <React.Suspense fallback={<PlainDiffFallback diff={diff.patch} />}>
                    <InlineTurnDiff diff={diff.patch} diffViewMode="unified" />
                </React.Suspense>
            ) : null}
        </div>
    );
});

export const TurnChangedFilePills = React.memo(({ files, turnId, isLatestTurn }: { files?: TurnChangedFile[]; turnId?: string; isLatestTurn: boolean }) => {
    const effectiveDirectory = useEffectiveDirectory();
    const [expanded, setExpanded] = React.useState(false);
    const [expandedFiles, setExpandedFiles] = React.useState<ReadonlySet<string>>(() => new Set());
    const inlineTurnId = isLatestTurn ? undefined : turnId;

    const toggleFile = React.useCallback((file: string) => {
        setExpandedFiles((previous) => {
            const next = new Set(previous);
            if (next.has(file)) next.delete(file);
            else next.add(file);
            return next;
        });
    }, []);

    if (!files || files.length === 0) return null;

    const hiddenCount = files.length - CHANGED_FILE_CHIP_LIMIT;
    const visibleFiles = expanded || hiddenCount <= 0 ? files : files.slice(0, CHANGED_FILE_CHIP_LIMIT);
    const interactive = isLatestTurn || Boolean(turnId);
    const expandedFilesInTurn = interactive
        ? files.filter((file) => expandedFiles.has(file.file) && canExpandChangedFile(file, effectiveDirectory))
        : [];
    return <>
        {interactive
            ? <InteractiveTurnChangedFilePills files={visibleFiles} turnId={inlineTurnId} expandedFiles={expandedFiles} onToggle={toggleFile} />
            : <StaticTurnChangedFilePills files={visibleFiles} />}
        {hiddenCount > 0 && <ChangedFileOverflow expanded={expanded} hiddenCount={hiddenCount} onToggle={() => setExpanded((value) => !value)} />}
        {expandedFilesInTurn.map((file) => (
            <div key={file.file} className="flex w-full basis-full flex-col">
                <TurnFileInlineDiff file={file} turnId={inlineTurnId} />
            </div>
        ))}
    </>;
});
