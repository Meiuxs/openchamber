import type { OpenCode } from '@opencode/client/promise';

import type { ForwardedGenerationInput, SmallModelClient } from '../small-model/contracts.js';
import { asNonEmptyString, isRecord } from '../shared/guards.js';

const SESSION_CLEANUP_TIMEOUT_MS = 2_000;
let sessionCleanupTimeoutMs = SESSION_CLEANUP_TIMEOUT_MS;

export const setSessionCleanupTimeoutForTest = (timeoutMs = SESSION_CLEANUP_TIMEOUT_MS) => {
  sessionCleanupTimeoutMs = timeoutMs;
};

type ErrorFields = {
  statusCode?: unknown;
  status?: unknown;
  cause?: unknown;
  error?: unknown;
  _tag?: unknown;
  name?: unknown;
  reason?: unknown;
  type?: unknown;
};

const isErrorFields = (value: unknown): value is ErrorFields => isRecord(value);

const readHttpStatus = (fields: ErrorFields | null | undefined): number | undefined => {
  if (!fields) return undefined;
  const cause = isErrorFields(fields.cause) ? fields.cause : null;
  for (const candidate of [fields.statusCode, fields.status, cause?.statusCode, cause?.status]) {
    if (candidate === 401 || candidate === '401') return 401;
  }
  return undefined;
};

const isProviderAuthRefusal = (error: ErrorFields): boolean => {
  const candidates = [error, isErrorFields(error.cause) ? error.cause : null, isErrorFields(error.error) ? error.error : null];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (readHttpStatus(candidate) === 401) return true;
    if (
      candidate._tag === 'ProviderAuthError'
      || candidate.name === 'ProviderAuthError'
      || candidate.reason === 'ProviderAuthError'
      || candidate.type === 'ProviderAuthError'
    ) return true;
  }
  return false;
};

const isString = (value: unknown): value is string => typeof value === 'string';

type SessionModelInput = { id: string; providerID: string; variant?: string };

const generateInOpenCodeSession = async (
  client: SmallModelClient,
  prompt: string,
  model: { id: unknown; providerID: unknown; variant?: string },
  signal: AbortSignal,
): Promise<string | null> => {
  if (!isString(model.id) || !isString(model.providerID)) return null;
  const sessionModel: SessionModelInput = {
    id: model.id,
    providerID: model.providerID,
  };
  if (model.variant) sessionModel.variant = model.variant;
  const created = await client.session.create({
    model: sessionModel,
    metadata: { openchamber: { kind: 'ephemeral-generation' } },
  }, { signal });
  const createdData: unknown = created;
  const createdFields = isRecord(createdData) ? createdData : null;
  const createdEnvelope = createdFields && isRecord(createdFields.data) ? createdFields.data : null;
  const sessionID = asNonEmptyString(createdFields?.id) ?? asNonEmptyString(createdEnvelope?.id);
  if (!sessionID) {
    throw Object.assign(new Error('OpenCode did not return a session for small model generation'), { statusCode: 502 });
  }
  try {
    const result = await client.session.generate({ sessionID, prompt }, { signal });
    return isString(result?.text) ? result.text : '';
  } finally {
    await client.session.remove(
      { sessionID },
      { signal: AbortSignal.timeout(sessionCleanupTimeoutMs) },
    ).catch(() => {});
  }
};

type GenerationOptions = OpenCode.RequestOptions & { signal: AbortSignal };

export const createSmallModelTextSender = (client: SmallModelClient) => {
  let useSessionTransport = false;
  return async (
    prompt: string,
    model: NonNullable<ForwardedGenerationInput['model']>,
    generationOptions: GenerationOptions,
  ): Promise<string> => {
    if (useSessionTransport) {
      const text = await generateInOpenCodeSession(client, prompt, model, generationOptions.signal);
      if (text !== null) return text;
    }
    try {
      const result = await client.experimental.generate.text(
        { prompt, model },
        generationOptions,
      );
      return isString(result?.text) ? result.text : '';
    } catch (error) {
      if (!isErrorFields(error) || !isProviderAuthRefusal(error)) throw error;
      const text = await generateInOpenCodeSession(client, prompt, model, generationOptions.signal);
      if (text === null) throw error;
      useSessionTransport = true;
      return text;
    }
  };
};
