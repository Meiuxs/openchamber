import React from 'react';
import type { TurnChangedFile } from '../../../lib/turns/types';
import { cn } from '@/lib/utils';
import { useChatSessionSelection } from '../../../chatColumnSession';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { getGitDiff } from '@/lib/gitDiffApi';
import { opencodeClient } from '@/lib/opencode/client';
import { toAbsoluteFilePath } from '@/lib/path-utils';
import { DEFAULT_CONTEXT_DIFF_LINES } from '@/components/views/diffView/diffContextLines';
import { PlainDiffFallback } from '../../parts/PlainDiffFallback';
import { dispatchRowExpand } from '../../../lib/scroll/timelineScrollIntent';
import { selectDiffPathMatch } from '../../../lib/turns/diffPaths';
import { chooseTurnFilePatch } from '../../../lib/turns/turnFilePatch';
import { addedFilePatch, directoryOf, isWithinSession, normalizeToolPatch } from './turnFilePatchHelpers';
import { createTurnDiffRequestCache, type TurnDiffRequestCache, type TurnFileDiff } from './turnFileDiffRequest';

const InlineTurnDiff = React.lazy(() =>
    import('../../parts/ToolPartDiffPreview').then((module) => ({ default: module.default })),
);

type InlineDiffState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; patch: string }
    | { status: 'error'; message: string };

export const ChangedFileExpandToggle = React.memo(({ file, expanded, onToggle }: {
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

export const TurnFileInlineDiff = React.memo(({
    file,
    turnId,
    requestCache,
}: {
    file: TurnChangedFile;
    turnId?: string;
    requestCache?: TurnDiffRequestCache;
}) => {
    const { t } = useI18n();
    const effectiveDirectory = useEffectiveDirectory();
    const { sessionId } = useChatSessionSelection();
    const runtime = React.useContext(RuntimeAPIContext);
    const [diff, setDiff] = React.useState<InlineDiffState>({ status: 'loading' });
    const fallbackRequestCache = React.useRef<TurnDiffRequestCache | null>(null);
    if (!fallbackRequestCache.current) fallbackRequestCache.current = createTurnDiffRequestCache();
    const turnDiffRequest = requestCache ?? fallbackRequestCache.current;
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
            let diffs: TurnFileDiff[] | null = null;
            try {
                diffs = await turnDiffRequest.load(
                    key,
                    () => opencodeClient.getSessionTurnDiff(sessionId, { directory: effectiveDirectory, from: turnId, context: DEFAULT_CONTEXT_DIFF_LINES }),
                );
            } catch {
                diffs = null;
            }
            const entry = diffs ? selectDiffPathMatch(path, diffs, (candidate) => candidate.file) : undefined;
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
            let addedPatch: string | null = null;
            try {
                if (inSession && runtime?.files?.readFile) {
                    const absolute = effectiveDirectory ? toAbsoluteFilePath(effectiveDirectory, path) : path;
                    const contents = await runtime.files.readFile(absolute, { directory: effectiveDirectory ?? undefined });
                    addedPatch = addedFilePatch(path, contents.content);
                }
            } catch {
                addedPatch = null;
            }
            if (addedPatch) return addedPatch;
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
    }, [effectiveDirectory, file, runtime, sessionId, t, turnDiffRequest, turnId]);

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
