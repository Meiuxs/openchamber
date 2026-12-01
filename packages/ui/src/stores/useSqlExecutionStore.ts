import { create } from 'zustand';

import type { SqlExecutionResult } from '@/lib/db-bindings/sql-execute';

export type SqlExecutionState =
  | { status: 'running'; startedAt: number }
  | { status: 'done'; result: SqlExecutionResult };

interface SqlExecutionStore {
  byKey: Record<string, SqlExecutionState>;
  setRun: (key: string) => void;
  setResult: (key: string, result: SqlExecutionResult) => void;
  clear: (key: string) => void;
}

export const useSqlExecutionStore = create<SqlExecutionStore>()((set) => ({
  byKey: {},
  setRun: (key) => set((state) => ({
    byKey: { ...state.byKey, [key]: { status: 'running', startedAt: Date.now() } },
  })),
  setResult: (key, result) => set((state) => ({
    byKey: { ...state.byKey, [key]: { status: 'done', result } },
  })),
  clear: (key) => set((state) => {
    const byKey = { ...state.byKey };
    delete byKey[key];
    return { byKey };
  }),
}));
