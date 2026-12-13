import { isRecord, isString } from '../shared/guards.js';

export interface ErrorFields {
  message?: unknown;
  name?: unknown;
  code?: unknown;
  status?: unknown;
  response?: unknown;
  cause?: unknown;
  data?: unknown;
}

export const isErrorFields = (error: unknown): error is ErrorFields => isRecord(error);
export const errorFields = <Value>(error: Value): ErrorFields | null => (isErrorFields(error) ? error : null);
export const responseStatus = <Value>(error: Value) => {
  const fields = errorFields(error);
  if (!fields) return undefined;
  const response = errorFields(fields.response);
  if (response?.status !== undefined) return response.status;
  const cause = errorFields(fields.cause);
  return errorFields(cause?.response)?.status;
};
export const unauthorized = <Value>(error: Value) => responseStatus(error) === 401 || errorFields(error)?.status === 401;
export const errorName = <Value>(error: Value): string | undefined => {
  const name = errorFields(error)?.name;
  return isString(name) ? name : undefined;
};
export const errorCode = <Value>(error: Value) => errorFields(error)?.code;
export const errorMessage = <Value>(error: Value) => {
  const message = errorFields(error)?.message;
  return isString(message) ? message : String(error);
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export const isLoopbackHost = (hostname: string) => LOOPBACK_HOSTS.has(hostname) || hostname.startsWith('127.');

export const endpointForRemote = (rawUrl: string | null | undefined) => {
  const value = String(rawUrl ?? '').trim();
  if (!value) return null;
  const scp = value.includes('://') ? null : value.match(/^(?:[^@\s]+@)?([^:/\s]+):(?!\/)(.+)$/);
  if (scp?.[1]) return { protocol: 'ssh' as const, host: scp[1].toLowerCase(), port: 22, path: '' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') {
    if (!url.hostname) return null;
    return {
      protocol: 'ssh' as const,
      host: url.hostname.toLowerCase(),
      port: Number(url.port) || 22,
      path: url.pathname,
    };
  }
  if (url.username || url.password) return null;
  const plainHttpAllowed = url.protocol === 'http:' && isLoopbackHost(url.hostname);
  if (url.protocol !== 'https:' && !plainHttpAllowed) return null;
  const secure = url.protocol === 'https:';
  return {
    protocol: secure ? 'https' as const : 'http' as const,
    host: url.hostname,
    port: Number(url.port) || (secure ? 443 : 80),
    path: url.pathname,
  };
};

