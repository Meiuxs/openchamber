import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TrackerItemSummary } from '@/lib/api/types';
import type { TrackerDescriptor } from '@/lib/trackers/types';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { trackerPresentation } from '@/lib/trackers/presentation';
import { cn } from '@/lib/utils';

import { MetaRow } from '../ReferenceMetaEditors';
import { ReferenceLabelChips } from '../ReferencePickerRow';
import { REFERENCE_META_TEXT, TRACKER_PRIORITY_KEYS } from '../referencePickerItems';
import { RelatedTrackerItem } from '../TrackerItemMeta';

const TrackerFieldRows: React.FC<{
    capabilities: Pick<TrackerDescriptor['capabilities'], 'fields'>;
    fields: TrackerItemSummary['fields'];
}> = ({ capabilities, fields: itemFields }) => {
    const fields = capabilities.fields ? itemFields ?? [] : [];
    return (
        <>
            {fields.map((field) => (
                <React.Fragment key={field.id}>
                    <dt dir="auto" className={cn('min-w-0 oc-ui-start-align typography-meta [overflow-wrap:anywhere]', REFERENCE_META_TEXT)}>{field.label}</dt>
                    <dd dir="auto" className="min-w-0 oc-ui-start-align typography-meta text-muted-foreground [overflow-wrap:anywhere]">{field.value}</dd>
                </React.Fragment>
            ))}
        </>
    );
};

const BlockerIdentifiers: React.FC<{
    identifiers: readonly string[];
    onOpen?: (identifier: string) => void;
}> = ({ identifiers, onOpen }) => (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {identifiers.map((identifier) => (onOpen ? (
            <button
                key={identifier}
                type="button"
                onClick={() => onOpen(identifier)}
                className="rounded-sm font-mono outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
                {identifier}
            </button>
        ) : (
            <span key={identifier} className="font-mono">{identifier}</span>
        )))}
    </span>
);

export const TrackerPreviewMetaFork: React.FC<{
    issue: TrackerItemSummary;
    parent: TrackerItemSummary | null;
    assignee: string | null | undefined;
    updated: string | null;
    labels: { name: string; color: string | null }[];
    capabilities: Pick<TrackerDescriptor['capabilities'], 'priority' | 'fields'>;
    feature: string | null;
    blockedBy: readonly string[];
    blocked: boolean;
    blockersControl?: React.ReactNode;
    assigneeControl?: React.ReactNode;
    onOpenIssue?: (issue: TrackerItemSummary) => void;
    onOpenIdentifier?: (identifier: string) => void;
}> = ({ issue, parent, assignee, updated, labels, capabilities, feature, blockedBy, blocked, blockersControl, assigneeControl, onOpenIssue, onOpenIdentifier }) => {
    const { t } = useI18n();
    return (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5">
            {parent ? (
                <MetaRow label={t('references.picker.preview.parent')}>
                    <RelatedTrackerItem issue={parent} onOpen={onOpenIssue} />
                </MetaRow>
            ) : null}
            {assigneeControl ? (
                <MetaRow label={t('references.picker.preview.assignee')}>{assigneeControl}</MetaRow>
            ) : assignee ? <MetaRow label={t('references.picker.preview.assignee')}>{assignee}</MetaRow> : null}
            {issue.container ? <MetaRow label={t(trackerPresentation(issue.provider).copy.containerMeta)}>{issue.container.name}</MetaRow> : null}
            {capabilities.priority && issue.priority && issue.priority !== 'none' ? (
                <MetaRow label={t('references.picker.preview.priority')}>{t(TRACKER_PRIORITY_KEYS[issue.priority])}</MetaRow>
            ) : null}
            <TrackerFieldRows capabilities={capabilities} fields={issue.fields} />
            {feature ? (
                <MetaRow label={t('references.picker.preview.feature')}>{feature}</MetaRow>
            ) : null}
            {blockersControl ? (
                <MetaRow label={t('references.picker.preview.blockedBy')}>{blockersControl}</MetaRow>
            ) : blocked ? (
                <MetaRow label={t('references.picker.preview.blockedBy')}>
                    <BlockerIdentifiers identifiers={blockedBy} onOpen={onOpenIdentifier} />
                </MetaRow>
            ) : null}
            {updated ? <MetaRow label={t('references.picker.preview.updated')}>{updated}</MetaRow> : null}
            {labels.length > 0 ? (
                <MetaRow label={t('references.picker.preview.labels')}><ReferenceLabelChips labels={labels} /></MetaRow>
            ) : null}
        </dl>
    );
};

export const TrackerCommentBoxFork: React.FC<{
    itemComments: boolean | undefined;
    ready: boolean;
    onComment?: (body: string) => Promise<boolean>;
}> = ({ itemComments, ready, onComment }) => {
    const { t } = useI18n();
    const [commentText, setCommentText] = React.useState('');
    const [postingComment, setPostingComment] = React.useState(false);
    const [commentError, setCommentError] = React.useState<string | null>(null);
    const sendComment = async () => {
        const body = commentText.trim();
        if (!onComment || !body || postingComment) return;
        setPostingComment(true);
        setCommentError(null);
        try {
            if (await onComment(body)) setCommentText('');
        } catch (error) {
            setCommentError(error instanceof Error && error.message ? error.message : String(error));
        } finally {
            setPostingComment(false);
        }
    };
    if (!(itemComments === true && onComment !== undefined && ready)) return null;
    return (
        <div className="flex flex-col gap-2 border-t border-edge pt-3">
            <Textarea
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                onKeyDown={(event) => {
                    if (isIMECompositionEvent(event)) return;
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void sendComment();
                    }
                }}
                placeholder={t('references.picker.preview.commentPlaceholder')}
                aria-label={t('references.picker.preview.commentPlaceholder')}
                rows={2}
                disabled={postingComment}
            />
            <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate typography-meta text-[var(--status-error-text)]">{commentError}</span>
                <Button size="sm" onClick={() => void sendComment()} disabled={postingComment || !commentText.trim()}>
                    {postingComment ? <Icon name="loader-4" className="size-3.5 animate-spin" /> : null}
                    {t('references.picker.preview.commentSend')}
                </Button>
            </div>
        </div>
    );
};

export const TrackerHostLinkFork: React.FC<{ shown: boolean; url: string; name: string }> = ({ shown, url, name }) => {
    const { t } = useI18n();
    if (!shown) return null;
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 typography-meta hover:bg-interactive-hover hover:text-foreground', REFERENCE_META_TEXT)}
                >
                    {name}
                    <Icon name="external-link" className="size-3.5" />
                </a>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>{t('contextTooltips.tracker.openOnHost', { host: name })}</TooltipContent>
        </Tooltip>
    );
};
