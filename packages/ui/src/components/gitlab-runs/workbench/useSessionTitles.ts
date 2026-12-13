import * as React from 'react';

import { opencodeClient } from '@/lib/opencode/client';

export type SessionTitleRequest = {
  sessionId: string;
  directory: string | null;
};

const MAX_CONCURRENT_READS = 4;
const FAILED_RETRY_MS = 60_000;

const titles = new Map<string, string | null>();
const failedAt = new Map<string, number>();
const inFlight = new Set<string>();
const queue: SessionTitleRequest[] = [];
let active = 0;
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/** Records a title this app has just written, so the rename shows everywhere at once. */
export const rememberSessionTitle = (sessionId: string, title: string): void => {
  titles.set(sessionId, title.trim() || null);
  failedAt.delete(sessionId);
  notify();
};

const read = async ({ sessionId, directory }: SessionTitleRequest): Promise<void> => {
  try {
    const session = await opencodeClient.getSession(sessionId, directory ?? undefined);
    titles.set(sessionId, session.title?.trim() || null);
    failedAt.delete(sessionId);
  } catch {
    titles.set(sessionId, null);
    failedAt.set(sessionId, Date.now());
  } finally {
    inFlight.delete(sessionId);
    notify();
  }
};

const pump = (): void => {
  while (active < MAX_CONCURRENT_READS && queue.length > 0) {
    const request = queue.shift();
    if (!request) return;
    active += 1;
    void read(request).finally(() => {
      active -= 1;
      pump();
    });
  }
};

const requestTitle = (request: SessionTitleRequest): void => {
  if (inFlight.has(request.sessionId)) return;
  if (titles.has(request.sessionId)) {
    const known = titles.get(request.sessionId);
    if (known !== null) return;
    const failed = failedAt.get(request.sessionId);
    if (failed === undefined) return;
    if (Date.now() - failed < FAILED_RETRY_MS) return;
  }
  inFlight.add(request.sessionId);
  queue.push(request);
  pump();
};

/**
 * The known titles among `requests`; a session not read yet is absent rather
 * than null, so a caller can tell "no title" from "not known yet".
 */
export const useSessionTitles = (requests: readonly SessionTitleRequest[]): ReadonlyMap<string, string | null> => {
  const [, rerender] = React.useReducer((count: number) => count + 1, 0);
  const requestsRef = React.useRef(requests);
  requestsRef.current = requests;
  React.useEffect(() => {
    listeners.add(rerender);
    return () => {
      listeners.delete(rerender);
    };
  }, []);

  const key = requests.map((request) => `${request.sessionId}\u0000${request.directory ?? ''}`).join('\u0001');
  React.useEffect(() => {
    for (const request of requestsRef.current) requestTitle(request);
    // The key stands for the request list; `requests` is a fresh array on every
    // render and would re-run this effect for nothing.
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
  failedAt.clear();
  inFlight.clear();
  queue.length = 0;
  active = 0;
};
