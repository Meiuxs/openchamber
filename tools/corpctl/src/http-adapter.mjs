/**
 * Generic HTTP adapter for registry-described intranet systems.
 *
 * The read path (health/describe/list/get/search) and the guarded write path
 * (create/update/delete) live here. Writes refuse to run without `confirm`,
 * check `readOnly`/`scope`, require a writable audit log when one is injected,
 * and always carry a deterministic idempotency key.
 *
 * Security invariants:
 * - Upstream error messages are fixed and never embed the upstream body or the
 *   credential.
 * - Redirects are never followed; any 3xx response is an upstream error.
 * - Loopback and link-local hosts are rejected unless the system explicitly
 *   allows them for tests or local gateways.
 * - Dry-run previews mask the credential header and redact the request body.
 */

import { createHash } from 'node:crypto';

import { CorpctlError, EXIT_CODES } from './errors.mjs';
import { isSensitiveKey, redact } from './redact.mjs';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const TEXT_TRUNCATE = 4000;

const READ_VERBS = ['list', 'get', 'search'];
const WRITE_VERBS = ['create', 'update', 'delete'];
const MASK = '***';

/** Build the adapter for one registry system. */
export function createHttpAdapter(
  system,
  { fetchImpl = fetch, credential, audit = null, now = Date.now } = {},
) {
  if (!system || typeof system !== 'object') {
    throw new CorpctlError('SYSTEM_INVALID', 'System configuration is invalid', {
      exitCode: EXIT_CODES.USAGE,
    });
  }

  const base = parseBaseUrl(system.baseUrl);
  const requestHeaders = buildRequestHeaders(credential);

  function buildUrl(pathTemplate, params = {}, options = {}) {
    assertSafePath(pathTemplate);
    const used = new Set();
    const relative = pathTemplate.replace(/^\/+/, '').replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, key) => {
      if (!(key in params) || params[key] === undefined || params[key] === null) {
        throw new CorpctlError('USAGE', `Missing path parameter: ${key}`, {
          exitCode: EXIT_CODES.USAGE,
        });
      }
      const raw = String(params[key]);
      if (raw === '' || raw === '.' || raw === '..') {
        throw unsafePathParameter(key);
      }
      used.add(key);
      return encodeURIComponent(raw);
    });

    const url = new URL(relative, base);
    if (url.origin !== base.origin) {
      throw new CorpctlError('UPSTREAM_ERROR', 'Cross-origin upstream request blocked', {
        exitCode: EXIT_CODES.UPSTREAM,
      });
    }
    assertPathContained(url, base, pathTemplate);
    assertHostAllowed(url, system.allowLoopback === true);

    appendParams(url, params, { skip: used, mode: 'append' });
    appendParams(url, options.query, { mode: 'set' });
    if (options.limitParam) {
      url.searchParams.set(options.limitParam, String(options.limit));
    }
    if (options.cursorParam && options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
      url.searchParams.set(options.cursorParam, String(options.cursor));
    }
    return url;
  }

  async function performRequest(url, { method = 'GET', headers = requestHeaders, body = null, timeoutMs } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), normalizeTimeout(timeoutMs));
    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          body,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        throw controller.signal.aborted ? timeoutError() : upstreamError();
      }

      if (response.status >= 300 && response.status < 400) {
        await cancelBody(response);
        throw new CorpctlError('UPSTREAM_ERROR', 'Upstream redirects are not allowed', {
          exitCode: EXIT_CODES.UPSTREAM,
        });
      }
      if (response.status < 200 || response.status >= 300) {
        await cancelBody(response);
        throw errorForStatus(response.status);
      }

      const text = await readBodyText(response);
      return { status: response.status, headers: response.headers, text };
    } catch (error) {
      if (error instanceof CorpctlError) throw error;
      throw controller.signal.aborted ? timeoutError() : upstreamError();
    } finally {
      clearTimeout(timer);
    }
  }

  function getResource(input) {
    return resolveResource(system, input && input.resource);
  }

  async function readPage(input, pathTemplate, resource) {
    const fields = normalizeFields(input.fields);
    assertFieldsAllowed(fields);
    const limit = normalizeLimit(input.limit);
    const limitParam = resolveParamName(resource.limitParam, 'limit');
    const cursorParam = resolveParamName(resource.cursorParam, 'cursor');
    const url = buildUrl(pathTemplate, input.params || {}, {
      query: input.query,
      limitParam,
      limit,
      cursorParam,
      cursor: input.cursor,
    });

    const { text, headers } = await performRequest(url, { timeoutMs: input.timeoutMs });
    const body = parseBody(text, headers.get('content-type'));
    if (body === null) {
      return { items: [], nextCursor: null, truncated: false };
    }
    const items = extractItems(body, resource.itemsField);
    const truncated = items.length > limit;

    return {
      items: projectItems(items.slice(0, limit), fields),
      nextCursor: nextCursorFrom(body, headers, { cursorParam, requestUrl: url }),
      truncated,
    };
  }

  async function health() {
    const path = typeof system.healthPath === 'string' && system.healthPath ? system.healthPath : '/health';
    const url = buildUrl(path);
    const started = now();
    await performRequest(url);
    return { status: 'ok', latencyMs: Math.max(0, now() - started) };
  }

  async function describe() {
    const resources = system.resources;
    let entries = [];
    if (Array.isArray(resources)) {
      entries = resources.map((resource, index) => [resource && resource.name ? resource.name : String(index), resource]);
    } else if (resources && typeof resources === 'object') {
      entries = Object.entries(resources);
    }

    return {
      system: {
        id: system.id,
        name: system.name,
        mode: system.mode,
        risk: system.risk ?? null,
        status: system.status ?? null,
        owner: system.owner ?? null,
        skill: system.skill ?? null,
        scopes: Array.isArray(system.scopes) ? [...system.scopes] : [],
      },
      resources: entries.map(([name, resource]) => {
        const readOnly = Boolean(resource && resource.readOnly);
        return {
          name,
          verbs: [...READ_VERBS, ...(readOnly ? [] : WRITE_VERBS)],
          scopes: resource && typeof resource.scope === 'string' ? [resource.scope] : [],
          readOnly,
        };
      }),
    };
  }

  async function list(input = {}) {
    const resource = getResource(input);
    const pathTemplate = requirePath(resource, 'path');
    return readPage(input, pathTemplate, resource);
  }

  async function get(input = {}) {
    const resource = getResource(input);
    const fields = normalizeFields(input.fields);
    assertFieldsAllowed(fields);
    const pathTemplate = requirePath(resource, 'itemPath', () => deriveItemPath(resource));
    const url = buildUrl(pathTemplate, input.params || {}, { query: input.query });
    const { text, headers } = await performRequest(url, { timeoutMs: input.timeoutMs });
    const body = parseBody(text, headers.get('content-type'));
    return projectValue(body, fields);
  }

  async function search(input = {}) {
    const resource = getResource(input);
    const pathTemplate = resource.searchPath || requirePath(resource, 'path');
    return readPage(input, pathTemplate, resource);
  }

  function previewHeaders() {
    return { [previewHeaderName()]: MASK };
  }

  function previewHeaderName() {
    if (credential && credential.headerName) return credential.headerName;
    const auth = system.auth && typeof system.auth === 'object' ? system.auth : {};
    const configured = auth.scheme ?? auth.header ?? 'Bearer';
    const normalized = String(configured).trim().toLowerCase();
    if (normalized === 'bearer' || normalized === 'basic') return 'Authorization';
    if (normalized === 'private-token' || normalized === 'private_token') return 'PRIVATE-TOKEN';
    if (normalized === 'cookie') return 'Cookie';
    return String(configured).trim() || 'Authorization';
  }

  function ensureAuditWritable() {
    if (!audit || typeof audit.ensureWritable !== 'function') return;
    try {
      audit.ensureWritable();
    } catch (error) {
      if (error instanceof CorpctlError) throw error;
      throw new CorpctlError('AUDIT_UNAVAILABLE', 'Audit log is not writable', {
        exitCode: EXIT_CODES.INTERNAL,
      });
    }
  }

  async function performWrite(input, { resource, verb, method, pathTemplate, includeBody }) {
    assertWritePreconditions(system, resource, {
      verb,
      confirm: input.confirm,
      dryRun: input.dryRun,
    });
    ensureAuditWritable();

    const url = buildUrl(pathTemplate, input.params || {}, { query: input.query });
    const data = input.data === undefined ? null : input.data;
    const idempotencyKey = resolveIdempotencyKey(input.idempotencyKey, {
      system: system.id ?? system.name ?? null,
      resource: resourceIdentifier(system, input.resource, resource),
      verb,
      method,
      target: `${url.pathname}${url.search}`,
      body: data,
      actor: input.actor ?? null,
    });

    if (input.dryRun === true) {
      return {
        dryRun: true,
        method,
        url: sanitizePreviewUrl(url),
        headers: previewHeaders(),
        body: redact(data),
        idempotencyKey,
      };
    }

    const headers = { ...requestHeaders };
    const body = includeBody ? serializeBody(data) : null;
    if (body !== null) headers['content-type'] = 'application/json';
    headers['Idempotency-Key'] = idempotencyKey;

    const { text, headers: responseHeaders } = await performRequest(url, {
      method,
      headers,
      body,
      timeoutMs: input.timeoutMs,
    });
    const responseBody = parseBody(text, responseHeaders.get('content-type'));
    return {
      data: responseBody ?? null,
      id: responseId(responseBody, input.params, resource),
      idempotencyKey,
    };
  }

  async function create(input = {}) {
    const resource = getResource(input);
    const pathTemplate = requirePath(resource, 'path');
    return performWrite(input, {
      resource,
      verb: 'create',
      method: 'POST',
      pathTemplate,
      includeBody: true,
    });
  }

  async function update(input = {}) {
    const resource = getResource(input);
    const pathTemplate = requirePath(resource, 'itemPath', () => deriveItemPath(resource));
    const method =
      resource && typeof resource.updateMethod === 'string' && resource.updateMethod
        ? resource.updateMethod
        : 'PUT';
    return performWrite(input, {
      resource,
      verb: 'update',
      method,
      pathTemplate,
      includeBody: true,
    });
  }

  async function remove(input = {}) {
    const resource = getResource(input);
    const pathTemplate = requirePath(resource, 'itemPath', () => deriveItemPath(resource));
    return performWrite(input, {
      resource,
      verb: 'delete',
      method: 'DELETE',
      pathTemplate,
      includeBody: false,
    });
  }

  return {
    health,
    describe,
    list,
    get,
    search,
    create,
    update,
    delete: remove,
  };
}

/**
 * Derive a deterministic idempotency key from the write intent. Objects are
 * serialized with sorted keys (arrays keep their order) so semantically equal
 * intents always hash to the same value, while `method` and the resolved
 * `target` path keep distinct requests for different ids apart.
 */
export function computeIdempotencyKey({ system, resource, verb, body, actor, method, target } = {}) {
  const payload = JSON.stringify(
    canonicalize({
      system: system ?? null,
      resource: resource ?? null,
      verb: verb ?? null,
      method: method ?? null,
      target: target ?? null,
      body: body === undefined ? null : body,
      actor: actor ?? null,
    }),
  );
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * Enforce the write preconditions for one resource before any credential is
 * resolved or any request is attempted. `dryRun` skips the confirmation check
 * but still requires a writable resource within a granted scope.
 *
 * @param {object} system registry system entry
 * @param {string|object} resourceKey resource name or resource object
 * @param {{verb?: string, confirm?: boolean, dryRun?: boolean}} input
 * @returns {object} the resolved resource
 */
export function assertWritePreconditions(system, resourceKey, input = {}) {
  if (!system || typeof system !== 'object') {
    throw new CorpctlError('SYSTEM_INVALID', 'System configuration is invalid', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
  const resource = resolveResource(system, resourceKey);
  assertWriteAllowed(system, resource);
  const options = input && typeof input === 'object' ? input : {};
  if (options.dryRun !== true && options.confirm !== true) {
    throw new CorpctlError('CONFIRMATION_REQUIRED', 'Write requires explicit confirmation', {
      exitCode: EXIT_CODES.CONFIRMATION,
    });
  }
  return resource;
}

function assertWriteAllowed(system, resource) {
  if (resource && resource.readOnly === true) {
    throw new CorpctlError('READ_ONLY', 'Resource is read-only', {
      exitCode: EXIT_CODES.AUTH,
    });
  }
  const granted = Array.isArray(system.scopes) ? system.scopes : [];
  const scope = resource && resource.scope;
  if (typeof scope !== 'string' || !granted.includes(scope)) {
    throw new CorpctlError('FORBIDDEN', 'Resource scope is not granted', {
      exitCode: EXIT_CODES.AUTH,
    });
  }
}

function resolveIdempotencyKey(explicit, intent) {
  if (explicit !== undefined && explicit !== null && String(explicit) !== '') {
    return String(explicit);
  }
  return computeIdempotencyKey(intent);
}

function resourceIdentifier(system, requested, resource) {
  if (typeof requested === 'string' && requested) return requested;
  if (resource && typeof resource.name === 'string' && resource.name) return resource.name;
  const resources = system.resources;
  if (resources && typeof resources === 'object' && !Array.isArray(resources)) {
    for (const [name, entry] of Object.entries(resources)) {
      if (entry === resource) return name;
    }
  }
  if (Array.isArray(resources)) {
    const match = resources.find((entry) => entry === resource);
    if (match && typeof match.name === 'string') return match.name;
  }
  return null;
}

function serializeBody(data) {
  if (data === null) return null;
  try {
    return JSON.stringify(data);
  } catch {
    throw new CorpctlError('USAGE', 'Write data is not JSON-serializable', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
}

function responseId(body, params, resource) {
  const idField = resource && typeof resource.idField === 'string' && resource.idField ? resource.idField : null;
  if (idField) {
    const picked = pickPath(body, idField);
    if (picked !== undefined && picked !== null) return picked;
  }
  if (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    body.id !== undefined &&
    body.id !== null
  ) {
    return body.id;
  }
  if (params && params.id !== undefined && params.id !== null) return params.id;
  return null;
}

function timeoutError() {
  return new CorpctlError('TIMEOUT', 'Upstream request timed out', {
    retryable: true,
    exitCode: EXIT_CODES.UPSTREAM,
  });
}

function upstreamError() {
  return new CorpctlError('UPSTREAM_ERROR', 'Upstream request failed', {
    retryable: true,
    exitCode: EXIT_CODES.UPSTREAM,
  });
}

function errorForStatus(status) {
  if (status === 401 || status === 403) {
    return new CorpctlError('AUTH_FAILED', 'Upstream authentication failed', {
      exitCode: EXIT_CODES.AUTH,
      details: { status },
    });
  }
  if (status === 404) {
    return new CorpctlError('NOT_FOUND', 'Upstream resource was not found', {
      exitCode: EXIT_CODES.NOT_FOUND,
      details: { status },
    });
  }
  if (status === 429) {
    return new CorpctlError('RATE_LIMITED', 'Upstream rate limit exceeded', {
      retryable: true,
      exitCode: EXIT_CODES.UPSTREAM,
      details: { status },
    });
  }
  if (status >= 500) {
    return new CorpctlError('UPSTREAM_ERROR', 'Upstream server error', {
      retryable: true,
      exitCode: EXIT_CODES.UPSTREAM,
      details: { status },
    });
  }
  return new CorpctlError('UPSTREAM_ERROR', 'Upstream request was rejected', {
    exitCode: EXIT_CODES.UPSTREAM,
    details: { status },
  });
}

function buildRequestHeaders(credential) {
  const headers = { accept: 'application/json' };
  if (credential && credential.headerName && credential.headerValue) {
    headers[credential.headerName] = credential.headerValue;
  }
  return headers;
}

function parseBaseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw invalidBaseUrl();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidBaseUrl();
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`;
  }
  return url;
}

function invalidBaseUrl() {
  return new CorpctlError('SYSTEM_INVALID', 'System baseUrl is not a valid HTTP URL', {
    exitCode: EXIT_CODES.USAGE,
  });
}

function assertSafePath(pathTemplate) {
  const invalid =
    typeof pathTemplate !== 'string' ||
    pathTemplate.trim() === '' ||
    /^[a-z][a-z0-9+.-]*:/i.test(pathTemplate) ||
    pathTemplate.includes('//') ||
    pathTemplate.includes('\\') ||
    pathTemplate.includes('?') ||
    pathTemplate.includes('#') ||
    pathTemplate.split('/').some((segment) => segment === '..' || segment === '.');
  if (invalid) {
    throw new CorpctlError('SYSTEM_INVALID', 'Resource path is not a safe relative path', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
}

/**
 * Verify the constructed URL still sits inside the declared resource path.
 * Parameter values are percent-encoded, so a dot segment can only escape by
 * being normalized away by `new URL`; comparing segment by segment catches
 * that and any other unexpected shape.
 */
function assertPathContained(url, base, pathTemplate) {
  const basePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  if (!url.pathname.startsWith(basePath)) throw unsafeResourcePath();

  const actualSegments = url.pathname.slice(basePath.length).split('/');
  const templateSegments = pathTemplate.replace(/^\/+/, '').split('/');
  if (actualSegments.length !== templateSegments.length) throw unsafeResourcePath();

  for (let index = 0; index < templateSegments.length; index += 1) {
    const template = templateSegments[index];
    const rawActual = actualSegments[index];
    if (/\{[A-Za-z0-9_.-]+\}/.test(template)) {
      // The value was percent-encoded, so it can never add a path segment.
      if (rawActual === '') throw unsafeResourcePath();
      continue;
    }
    let actual;
    try {
      actual = decodeURIComponent(rawActual);
    } catch {
      throw unsafeResourcePath();
    }
    if (actual !== template) throw unsafeResourcePath();
  }
}

function unsafePathParameter(key) {
  return new CorpctlError('SYSTEM_INVALID', `Path parameter ${key} is not a safe path segment`, {
    exitCode: EXIT_CODES.USAGE,
  });
}

function unsafeResourcePath() {
  return new CorpctlError('SYSTEM_INVALID', 'Path parameters escaped the resource path', {
    exitCode: EXIT_CODES.USAGE,
  });
}

function assertHostAllowed(url, allowLoopback) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CorpctlError('UPSTREAM_ERROR', 'Upstream URL scheme is not allowed', {
      exitCode: EXIT_CODES.UPSTREAM,
    });
  }
  if (allowLoopback || !isLoopbackOrLinkLocal(url.hostname)) return;
  throw loopbackError();
}

function loopbackError() {
  return new CorpctlError('UPSTREAM_ERROR', 'Upstream host is not permitted by policy', {
    exitCode: EXIT_CODES.UPSTREAM,
  });
}

function isLoopbackOrLinkLocal(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::') return true;
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (mapped.startsWith('127.') || mapped.startsWith('169.254.')) return true;
    // URL normalizes IPv4-mapped addresses to hex, e.g. ::ffff:7f00:1.
    if (/^7f[0-9a-f]{1,2}:/.test(mapped)) return true;
    if (/^a9fe:/.test(mapped)) return true;
  }
  if (/^127\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (host === '0.0.0.0') return true;
  // fe80::/10 link-local IPv6 addresses.
  if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true;
  return false;
}

function appendParams(url, source, { skip = null, mode = 'append' } = {}) {
  if (!source || typeof source !== 'object') return;
  for (const [key, value] of Object.entries(source)) {
    if (skip && skip.has(key)) continue;
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (mode === 'set') {
        url.searchParams.set(key, String(item));
      } else {
        url.searchParams.append(key, String(item));
      }
    }
  }
}

function normalizeTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) return DEFAULT_TIMEOUT_MS;
  return timeout;
}

function normalizeLimit(value) {
  const limit = Number(value === undefined || value === null ? DEFAULT_LIMIT : value);
  if (!Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** Resolve a pagination parameter name; explicit null/false disables it. */
function resolveParamName(value, fallback) {
  if (value === null || value === false) return null;
  if (typeof value === 'string' && value.trim() !== '') return value;
  return fallback;
}

/** Copy a URL and mask sensitive query values before showing it to a user. */
function sanitizePreviewUrl(url) {
  const preview = new URL(url.toString());
  for (const key of [...preview.searchParams.keys()]) {
    if (isSensitiveKey(key)) preview.searchParams.set(key, MASK);
  }
  return preview.toString();
}

/** Rebuild `value` with sorted object keys; array order is preserved. */
function canonicalize(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => canonicalize(item, seen));
  const output = {};
  for (const key of Object.keys(value).sort()) {
    output[key] = canonicalize(value[key], seen);
  }
  return output;
}

function normalizeFields(fields) {
  if (fields === undefined || fields === null) return [];
  if (!Array.isArray(fields)) {
    throw new CorpctlError('USAGE', 'fields must be an array', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
  return fields.map((field) => String(field)).filter((field) => field.length > 0);
}

const FORBIDDEN_FIELD_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function assertFieldsAllowed(fields) {
  for (const field of fields) {
    const segments = field.split('.');
    if (
      isSensitiveKey(field) ||
      segments.some((segment) => isSensitiveKey(segment)) ||
      segments.some((segment) => FORBIDDEN_FIELD_SEGMENTS.has(segment))
    ) {
      throw new CorpctlError('FIELDS_FORBIDDEN', 'Requested fields include a forbidden key', {
        exitCode: EXIT_CODES.USAGE,
      });
    }
  }
}

function resolveResource(system, requested) {
  if (requested && typeof requested === 'object') return requested;
  if (typeof requested === 'string') {
    const resources = system.resources;
    if (resources && !Array.isArray(resources) && resources[requested]) {
      return resources[requested];
    }
    if (Array.isArray(resources)) {
      const match = resources.find((resource) => resource && resource.name === requested);
      if (match) return match;
    }
  }
  throw new CorpctlError('SYSTEM_INVALID', 'Resource is not defined for this system', {
    exitCode: EXIT_CODES.USAGE,
  });
}

function requirePath(resource, key, fallback = null) {
  if (resource && typeof resource[key] === 'string' && resource[key]) return resource[key];
  if (typeof fallback === 'function') return fallback();
  if (typeof fallback === 'string') return fallback;
  throw new CorpctlError('SYSTEM_INVALID', `Resource ${key} is not configured`, {
    exitCode: EXIT_CODES.USAGE,
  });
}

function deriveItemPath(resource) {
  const basePath = typeof resource.path === 'string' ? resource.path.replace(/\/+$/, '') : '';
  if (!basePath) {
    throw new CorpctlError('SYSTEM_INVALID', 'Resource path is not configured', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
  return `${basePath}/{id}`;
}

async function readBodyText(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await cancelBody(response);
    throw bodyTooLarge();
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw bodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may already be released after a cancel or timeout.
    }
  }

  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return decodeText(bytes, response.headers.get('content-type') || '');
}

function bodyTooLarge() {
  return new CorpctlError('UPSTREAM_ERROR', 'Upstream response exceeded the 10 MB limit', {
    exitCode: EXIT_CODES.UPSTREAM,
  });
}

async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Ignoring a failed cancel keeps the original status error intact.
  }
}

function decodeText(bytes, contentType) {
  const match = /charset="?([^";]+)"?/i.exec(contentType || '');
  const charset = match ? match[1].trim() : 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function parseBody(text, contentType) {
  const trimmed = text.trim();
  if (trimmed === '') return null;

  const declaredJson = /[/+]json\b/i.test(contentType || '');
  if (declaredJson) {
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new CorpctlError('UPSTREAM_ERROR', 'Upstream returned invalid JSON', {
        exitCode: EXIT_CODES.UPSTREAM,
      });
    }
  }

  if (!contentType) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through and return text.
    }
  }

  return text.slice(0, TEXT_TRUNCATE);
}

function extractItems(body, itemsField) {
  let candidate;
  if (itemsField) {
    candidate = pickPath(body, itemsField);
  } else if (Array.isArray(body)) {
    candidate = body;
  } else if (body && typeof body === 'object' && Array.isArray(body.items)) {
    candidate = body.items;
  }
  if (!Array.isArray(candidate)) {
    throw new CorpctlError('UPSTREAM_ERROR', 'Upstream response did not contain an items array', {
      exitCode: EXIT_CODES.UPSTREAM,
    });
  }
  return candidate;
}

function nextCursorFrom(body, headers, { cursorParam = 'cursor', requestUrl = null } = {}) {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const key of ['nextCursor', 'next_cursor']) {
      const value = body[key];
      if (typeof value === 'string' && value) return value;
      if (typeof value === 'number') return String(value);
    }
    if (body.meta && typeof body.meta === 'object') {
      for (const key of ['nextCursor', 'next_cursor']) {
        const value = body.meta[key];
        if (typeof value === 'string' && value) return value;
        if (typeof value === 'number') return String(value);
      }
    }
  }

  const nextPage = headers.get('x-next-page');
  if (nextPage !== null) {
    const trimmed = String(nextPage).trim();
    // GitLab sends an empty X-Next-Page on the last page.
    return trimmed === '' ? null : trimmed;
  }
  const page = headers.get('x-page');
  if (page !== null) {
    const trimmed = String(page).trim();
    // X-Page is the page just served; the cursor is the next one.
    if (/^\d+$/.test(trimmed)) return String(Number(trimmed) + 1);
  }

  const link = headers.get('link');
  if (link) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(link);
    if (match) {
      let next;
      try {
        next = new URL(match[1], requestUrl || undefined);
      } catch {
        return null;
      }
      if (requestUrl && next.origin !== requestUrl.origin) return null;
      const value = cursorParam ? next.searchParams.get(cursorParam) : null;
      if (value) return value;
      return next.toString();
    }
  }

  return null;
}

function projectItems(items, fields) {
  if (fields.length === 0) return items;
  return items.map((item) => projectValue(item, fields));
}

function projectValue(value, fields) {
  if (!fields || fields.length === 0) return value;
  if (Array.isArray(value)) return value.map((item) => projectValue(item, fields));
  if (!value || typeof value !== 'object') return value;

  const output = {};
  for (const field of fields) {
    const picked = pickPath(value, field);
    if (picked !== undefined) {
      setPath(output, field, picked);
    }
  }
  return output;
}

function pickPath(value, path) {
  if (!path) return undefined;
  return String(path)
    .split('.')
    .reduce((current, key) => {
      if (current === null || current === undefined || typeof current !== 'object') return undefined;
      return current[key];
    }, value);
}

function setPath(target, path, value) {
  const keys = String(path).split('.');
  let current = target;
  for (let index = 0; index < keys.length - 1; index += 1) {
    const key = keys[index];
    if (FORBIDDEN_FIELD_SEGMENTS.has(key)) return;
    if (!current[key] || typeof current[key] !== 'object') {
      safeAssign(current, key, {});
    }
    current = current[key];
  }
  const last = keys[keys.length - 1];
  if (FORBIDDEN_FIELD_SEGMENTS.has(last)) return;
  safeAssign(current, last, value);
}

function safeAssign(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}
