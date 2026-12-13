import { computeCacheHitRate, sumTokenBreakdown } from '@/stores/utils/tokenUtils';

export type TurnUsageTokens = {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: {
        read?: number;
        write?: number;
    };
};

export type TurnUsageStep = {
    info: {
        role?: string;
        tokens?: TurnUsageTokens;
        providerID?: string;
        modelID?: string;
    };
};

export type TurnUsage = {
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    cacheHitPercent: number | null;
    providerID: string | null;
    modelID: string | null;
};

export const TURN_USAGE_PILL_CLASS = 'inline-flex shrink-0 items-center gap-1 rounded-md border border-edge-muted px-1.5 py-px tabular-nums text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';
export const TURN_USAGE_ICON_CLASS = 'h-3.5 w-3.5 shrink-0';
export const TURN_USAGE_CARD_CLASS = 'min-w-[15rem] max-w-[20rem] p-3 text-start';

const reportedTokens = (info: TurnUsageStep['info']): TurnUsageTokens | null => {
    const tokens = info.tokens;
    if (!tokens || sumTokenBreakdown(tokens) <= 0) return null;
    return tokens;
};

export const readTurnUsage = (steps: readonly TurnUsageStep[]): TurnUsage | null => {
    let input = 0;
    let output = 0;
    let reasoning = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let providerID: string | null = null;
    let modelID: string | null = null;
    let reported = false;

    for (const { info } of steps) {
        const tokens = reportedTokens(info);
        if (!tokens) continue;
        reported = true;
        input += tokens.input ?? 0;
        output += tokens.output ?? 0;
        reasoning += tokens.reasoning ?? 0;
        cacheRead += tokens.cache?.read ?? 0;
        cacheWrite += tokens.cache?.write ?? 0;
        providerID = info.providerID ?? null;
        modelID = info.modelID ?? null;
    }

    if (!reported) return null;

    const hit = computeCacheHitRate({ input, cache: { read: cacheRead, write: cacheWrite } });
    return {
        input,
        output,
        reasoning,
        cacheRead,
        cacheWrite,
        total: input + output + reasoning + cacheRead + cacheWrite,
        cacheHitPercent: hit.hasInput ? hit.percent : null,
        providerID,
        modelID,
    };
};

export const formatTokenCount = (value: number, locale: string): string => value.toLocaleString(locale);

export const formatPercent = (value: number, locale: string): string => {
    const rounded = Math.round(value * 10) / 10;
    return rounded.toLocaleString(locale, { maximumFractionDigits: 1 });
};
