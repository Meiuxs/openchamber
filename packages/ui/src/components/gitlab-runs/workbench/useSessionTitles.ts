/**
 * The titles of automation sessions, read once and shared by every surface.
 *
 * Automation sessions are hidden from the session listing, so their titles are
 * not in any store the UI already reads, and the run ledger records only which
 * sessions a run opened. A title is therefore read from the server on demand,
 * once per session, and kept for the rest of the app run: a title changes only
 * when a person renames the session, which this module is told about directly.
 *
 * A failed read is remembered too. A session deleted outside this app would
 * otherwise be re-requested on every render, and the row is already marked as
 * removed by the surface that owns it.
 */
import * as React from 'react';

import { opencodeClient } from '@/lib/opencode/client';

export type SessionTitleRequest = {
  sessionId: string;
  directory: string | null;
};

const titles = new Map<string, string | null>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/** Records a title this app has just written, so the rename shows everywhere at once. */
export const rememberSessionTitle = (sessionId: string, title: string): void => {
  titles.set(sessionId, title.trim() || null);
  notify();
};

const readTitle = async ({ sessionId, directory }: SessionTitleRequest): Promise<void> => {
  if (titles.has(sessionId) || inFlight.has(sessionId)) return;
  inFlight.add(sessionId);
  try {
    const session = await opencodeClient.getSession(sessionId, directory ?? undefined);
    titles.set(sessionId, session.title?.trim() || null);
  } catch {
    titles.set(sessionId, null);
  } finally {
    inFlight.delete(sessionId);
    notify();
  }
};

/**
 * The known titles among `requests`; a session not read yet is absent rather
 * than null, so a caller can tell "no title" from "not known yet".
 */
export const useSessionTitles = (requests: readonly SessionTitleRequest[]): ReadonlyMap<string, string | null> => {
  const [, rerender] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => {
    listeners.add(rerender);
    return () => {
      listeners.delete(rerender);
    };
  }, []);

  const key = requests.map((request) => `${request.sessionId}\u0000${request.directory ?? ''}`).join('\u0001');
  React.useEffect(() => {
    for (const request of requests) void readTitle(request);
    // The key stands for the request list; `requests` is a fresh array on every
    // render and would re-run this effect for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const known = new Map<string, string | null>();
  for (const { sessionId } of requests) {
    if (titles.has(sessionId)) known.set(sessionId, titles.get(sessionId) ?? null);
  }
  return known;
};

/** Tests only: forget every read title so one case cannot answer another. */
export const resetSessionTitleCacheForTests = (): void => {
  titles.clear();
  inFlight.clear();
};
