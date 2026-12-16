import { create } from 'zustand';

import type { SqlExecutionResult } from '@/lib/db-bindings/sql-execute';

export interface SqlExecutionBinding {
  entryName: string;
  alias: string;
  readonly: boolean;
}

type SqlExecutionState =
  | { status: 'running'; startedAt: number }
  | { status: 'done'; result: SqlExecutionResult; binding: SqlExecutionBinding };

interface SqlExecutionStore {
  byKey: Record<string, SqlExecutionState>;
  setRun: (key: string) => void;
  setResult: (key: string, result: SqlExecutionResult, binding: SqlExecutionBinding) => void;
  clear: (key: string) => void;
  clearSession: (sessionId: string) => void;
  clearAll: () => void;
}

export const useSqlExecutionStore = create<SqlExecutionStore>()((set) => ({
  byKey: {},
  setRun: (key) => set((state) => ({
    byKey: { ...state.byKey, [key]: { status: 'running', startedAt: Date.now() } },
  })),
  setResult: (key, result, binding) => set((state) => ({
    byKey: { ...state.byKey, [key]: { status: 'done', result, binding } },
  })),
  clear: (key) => set((state) => {
    const byKey = { ...state.byKey };
    delete byKey[key];
    return { byKey };
  }),
  clearSession: (sessionId) => set((state) => {
    const prefix = `${sessionId}:`;
    const entries = Object.entries(state.byKey).filter(([key]) => !key.startsWith(prefix));
    if (entries.length === Object.keys(state.byKey).length) return state;
    return { byKey: Object.fromEntries(entries) };
  }),
  clearAll: () => set({ byKey: {} }),
}));
