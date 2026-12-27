export type TurnFileDiff = { file: string; patch: string };

export interface TurnDiffRequestCache {
    load(key: string, loader: () => Promise<TurnFileDiff[]>): Promise<TurnFileDiff[]>;
    clear(): void;
}

export const createTurnDiffRequestCache = (): TurnDiffRequestCache => {
    let current: { key: string; promise: Promise<TurnFileDiff[]> } | null = null;
    return {
        load: (key, loader) => {
            if (current?.key === key) return current.promise;
            const promise = loader();
            current = { key, promise };
            promise.catch(() => {
                if (current?.promise === promise) current = null;
            });
            return promise;
        },
        clear: () => {
            current = null;
        },
    };
};
