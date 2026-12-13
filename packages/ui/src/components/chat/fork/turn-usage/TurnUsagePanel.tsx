import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { Tooltip, TooltipContent } from '@/components/ui/tooltip';
import { useI18n, type I18nKey, type I18nParams } from '@/lib/i18n';
import { formatTelemetryTokens } from '../../work-status/telemetry';
import {
    TURN_USAGE_CARD_CLASS,
    TURN_USAGE_ICON_CLASS,
    TURN_USAGE_PILL_CLASS,
    formatPercent,
    formatTokenCount,
    type TurnUsage,
} from './turnUsage';

type TurnUsageRow = {
    key: string;
    label: string;
    value: string;
    title?: string;
};

type Translate = (key: I18nKey, params?: I18nParams) => string;

const tokens = (value: number, locale: string) => `${formatTokenCount(value, locale)} tok`;

const turnUsageRows = (usage: TurnUsage, t: Translate, locale: string): TurnUsageRow[] => {
    const rows: TurnUsageRow[] = [];

    if (usage.providerID && usage.modelID) {
        const model = `${usage.providerID}/${usage.modelID}`;
        rows.push({ key: 'providerModel', label: t('chat.turnUsage.providerModel'), value: model, title: model });
    }
    if (usage.cacheHitPercent !== null) {
        rows.push({ key: 'cacheHit', label: t('contextSidebar.tokens.cacheHit'), value: `${formatPercent(usage.cacheHitPercent, locale)}%` });
    }
    rows.push({ key: 'uncachedInput', label: t('chat.turnUsage.uncachedInput'), value: tokens(usage.input, locale) });
    rows.push({ key: 'cacheRead', label: t('contextSidebar.tokens.cacheRead'), value: tokens(usage.cacheRead, locale) });
    if (usage.cacheWrite > 0) {
        rows.push({ key: 'cacheWrite', label: t('contextSidebar.tokens.cacheWrite'), value: tokens(usage.cacheWrite, locale) });
    }
    rows.push({ key: 'output', label: t('contextSidebar.tokens.output'), value: tokens(usage.output, locale) });
    if (usage.reasoning > 0) {
        rows.push({ key: 'reasoning', label: t('contextSidebar.tokens.reasoning'), value: tokens(usage.reasoning, locale) });
    }

    return rows;
};

function TurnUsageHeader({ usage }: { usage: TurnUsage }): React.ReactElement {
    const { t, locale } = useI18n();
    return (
        <div className="mb-2 flex items-baseline justify-between gap-4 typography-meta">
            <span className="text-muted-foreground">{t('chat.turnUsage.title')}</span>
            <span className="tabular-nums">{tokens(usage.total, locale)}</span>
        </div>
    );
}

function TurnUsageRows({ usage }: { usage: TurnUsage }): React.ReactElement {
    const { t, locale } = useI18n();
    return (
        <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 typography-meta">
            {turnUsageRows(usage, t, locale).map((row) => (
                <React.Fragment key={row.key}>
                    <span className="text-muted-foreground">{row.label}</span>
                    <span className="min-w-0 truncate text-end tabular-nums" title={row.title}>{row.value}</span>
                </React.Fragment>
            ))}
        </div>
    );
}

export function TurnUsageCard({ usage }: { usage: TurnUsage }): React.ReactElement {
    return (
        <div data-turn-usage-card="" className={TURN_USAGE_CARD_CLASS}>
            <TurnUsageHeader usage={usage} />
            <TurnUsageRows usage={usage} />
        </div>
    );
}

export function TurnUsagePill({ usage, leading }: { usage: TurnUsage; leading: boolean }): React.ReactElement {
    const { t } = useI18n();
    const [open, setOpen] = React.useState(false);
    const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);

    return (
        <span data-fact-priority="2" className="message-footer__fact inline-flex items-center gap-1">
            {leading ? <span className="opacity-60" aria-hidden>·</span> : null}
            <button
                ref={setAnchor}
                type="button"
                data-turn-usage=""
                aria-haspopup="dialog"
                className={TURN_USAGE_PILL_CLASS}
                onPointerDown={(event) => event.stopPropagation()}
                onPointerEnter={() => setOpen(true)}
                onPointerLeave={() => setOpen(false)}
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
            >
                <Icon name="database-2" className={TURN_USAGE_ICON_CLASS} />
                <span>{t('chat.turnUsage.pill', { tokens: formatTelemetryTokens(usage.total) })}</span>
            </button>
            {open && anchor ? (
                <Tooltip open onOpenChange={(next) => { if (!next) setOpen(false); }}>
                    <TooltipContent anchor={anchor} side="top" sideOffset={6} surface="card" className="p-0">
                        <TurnUsageCard usage={usage} />
                    </TooltipContent>
                </Tooltip>
            ) : null}
        </span>
    );
}

export function TurnUsageTooltip({ anchor, usage, onClose }: { anchor: HTMLElement | null; usage: TurnUsage; onClose: () => void }): React.ReactElement {
    return (
        <Tooltip open onOpenChange={(next) => { if (!next) onClose(); }}>
            <TooltipContent anchor={anchor} side="top" sideOffset={6} surface="card" className="p-0">
                <TurnUsageCard usage={usage} />
            </TooltipContent>
        </Tooltip>
    );
}

export function TurnUsageSheet({ usage, onClose }: { usage: TurnUsage; onClose: () => void }): React.ReactElement {
    const { t } = useI18n();
    return (
        <MobileOverlayPanel open onClose={onClose} title={t('chat.turnUsage.title')} subheader={<TurnUsageHeader usage={usage} />}>
            <TurnUsageRows usage={usage} />
        </MobileOverlayPanel>
    );
}
