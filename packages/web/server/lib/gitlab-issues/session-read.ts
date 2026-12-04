import { isRecord } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { assistantText } from './gitlab.js';

export const SESSION_READ_TIMEOUT_MS = 30_000;

export interface ClientLike {
  session: {
    active(): Promise<JsonValue>;
    create(payload: JsonObject): Promise<JsonValue>;
    prompt(input: { sessionID: string; text: string }): Promise<JsonValue>;
    interrupt(input: { sessionID: string }): Promise<JsonValue>;
    get(input: { sessionID: string }): Promise<JsonValue>;
  };
  message: {
    list(input: { sessionID: string; limit: number; order: string }): Promise<JsonValue>;
  };
}

export type SessionResult =
  | { status: 'busy' }
  | { status: 'unknown' }
  | { status: 'failed' }
  | { status: 'idle'; text: string; completedAt: number };

export interface SessionClock {
  since?: string | null | undefined;
}

const isJsonRecord = (value: unknown): value is JsonObject => isRecord(value);
const isInteger = (value: unknown): value is number => Number.isInteger(value);

export const withTimeout = async <Value>(promise: Promise<Value>, timeoutMs: number, label: string): Promise<Value> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const readSessionResult = async (client: ClientLike, sessionID: string): Promise<SessionResult> => {
  let response: JsonValue;
  try {
    response = await withTimeout(client.session.active(), SESSION_READ_TIMEOUT_MS, 'session.active');
  } catch {
    return { status: 'unknown' };
  }
  const active = isJsonRecord(response) && isJsonRecord(response.data) ? response.data : response;
  if (isJsonRecord(active) && Object.hasOwn(active, sessionID)) return { status: 'busy' };
  let listed: JsonValue;
  try {
    listed = await withTimeout(
      client.message.list({ sessionID, limit: 50, order: 'desc' }),
      SESSION_READ_TIMEOUT_MS,
      'message.list',
    );
  } catch {
    return { status: 'unknown' };
  }
  const records = (isJsonRecord(listed) && Array.isArray(listed.data) ? listed.data : [])
    .map((item) => (isJsonRecord(item) ? item : {}));
  const latestAssistant = records.find((record) => record?.type === 'assistant');
  if (!latestAssistant) {
    return { status: records.some((record) => record?.type === 'idle') ? 'failed' : 'busy' };
  }
  const time = isJsonRecord(latestAssistant?.time) ? latestAssistant.time : null;
  const finishedAt = isInteger(time?.completed) ? time.completed : null;
  if (!finishedAt) return { status: 'busy' };
  const assistant = records.find((record) => record?.type === 'assistant' && assistantText(record).length > 0);
  return {
    status: 'idle',
    text: assistantText(assistant),
    completedAt: finishedAt,
  };
};

export const sessionFinished = (run: SessionClock, result: SessionResult) => result.status === 'idle'
  && Number.isFinite(result.completedAt)
  && result.completedAt >= Date.parse(run.since ?? '');

export const sessionFailed = (run: SessionClock, result: SessionResult) => result.status === 'failed'
  || (sessionFinished(run, result) && !String(result.status === 'idle' ? result.text : '').trim());
