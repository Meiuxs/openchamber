import { z } from 'zod';

import { engineForScheme, engineFromText } from './engine-detect.js';
import { DB_SSL_MODES, type DbEngine, type DbSslMode } from './types.js';

const MAX_CONNECTION_TEXT_BYTES = 8192;

export interface ParsedConnectionFields {
  engine?: DbEngine;
  host?: string;
  port?: string;
  database?: string;
  username?: string;
  password?: string;
  sslMode?: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
}

export type ParseConnectionResult =
  | { ok: true; fields: ParsedConnectionFields }
  | { ok: false; error: string };

export const portProblemOf = (value: string): string | null => {
  if (!/^\d{1,5}$/.test(value)) return 'Port must be a number between 1 and 65535.';
  const port = Number(value);
  return port >= 1 && port <= 65535 ? null : 'Port must be a number between 1 and 65535.';
};

export const normalizedPortOf = (raw: string): { ok: true; value: string } | { ok: false } => {
  const value = raw.trim();
  if (portProblemOf(value) !== null) return { ok: false };
  return { ok: true, value: String(Number(value)) };
};

const decodePart = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseSslModeValue = (raw: string | null | undefined): { ok: true; value: DbSslMode | undefined } | { ok: false } => {
  if (raw === null || raw === undefined || raw.trim() === '') return { ok: true, value: undefined };
  const parsed = z.enum(DB_SSL_MODES).safeParse(raw.trim().toLowerCase());
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
};

const parseSqliteConnection = (text: string): ParseConnectionResult => {
  const match = /^sqlite:(.*)$/i.exec(text);
  if (!match) return { ok: false, error: 'The connection string could not be parsed' };
  let remainder = match[1] ?? '';
  const queryIndex = remainder.indexOf('?');
  if (queryIndex !== -1) remainder = remainder.slice(0, queryIndex);
  if (remainder.startsWith('//')) {
    remainder = remainder.slice(2);
    remainder = remainder.replace(/^\/([A-Za-z]:[\\/])/, '$1');
  }
  const database = decodePart(remainder).trim();
  if (database === '') return { ok: false, error: 'SQLite connection strings need a database path' };
  return { ok: true, fields: { engine: 'sqlite', database } };
};

const parseUrlConnection = (withoutJdbc: string): ParseConnectionResult => {
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(withoutJdbc);
  if (!schemeMatch) return { ok: false, error: 'The connection string could not be parsed' };
  const engine = engineForScheme(schemeMatch[1] ?? '');
  if (engine === undefined) return { ok: false, error: 'The connection string uses an unsupported database type' };
  let url: URL;
  try {
    url = new URL(withoutJdbc);
  } catch {
    return { ok: false, error: 'The connection string could not be parsed' };
  }
  const host = decodePart(url.hostname).replace(/^\[|\]$/g, '');
  if (host === '') return { ok: false, error: 'The connection string needs a host' };
  let port = '';
  if (url.port !== '') {
    const normalized = normalizedPortOf(url.port);
    if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
    port = normalized.value;
  }
  let sslMode: DbSslMode | undefined;
  let sslRootCert: string | undefined;
  let sslCert: string | undefined;
  let sslKey: string | undefined;
  let username = decodePart(url.username);
  let password = decodePart(url.password);
  for (const [key, value] of url.searchParams) {
    const normalizedKey = key.toLowerCase();
    if (sslMode === undefined && (normalizedKey === 'sslmode' || normalizedKey === 'ssl_mode')) {
      const parsedSsl = parseSslModeValue(value);
      if (!parsedSsl.ok) return { ok: false, error: 'The connection string has an unsupported sslMode' };
      sslMode = parsedSsl.value;
    }
    if (sslRootCert === undefined && normalizedKey === 'sslrootcert') sslRootCert = value.trim();
    if (sslCert === undefined && normalizedKey === 'sslcert') sslCert = value.trim();
    if (sslKey === undefined && normalizedKey === 'sslkey') sslKey = value.trim();
    if (username === '' && (normalizedKey === 'user' || normalizedKey === 'username' || normalizedKey === 'uid')) {
      username = value;
    }
    if (password === '' && (normalizedKey === 'password' || normalizedKey === 'pwd' || normalizedKey === 'pass')) {
      password = value;
    }
  }
  const rawPath = url.pathname.replace(/^\/+/, '');
  const database = decodePart(rawPath.split('/')[0] ?? '').trim();
  const fields: ParsedConnectionFields = { engine };
  if (port !== '') fields.port = port;
  if (database !== '') fields.database = database;
  if (username !== '') fields.username = username;
  if (password !== '') fields.password = password;
  if (sslMode !== undefined) fields.sslMode = sslMode;
  if (sslRootCert !== undefined && sslRootCert !== '') fields.sslRootCert = sslRootCert;
  if (sslCert !== undefined && sslCert !== '') fields.sslCert = sslCert;
  if (sslKey !== undefined && sslKey !== '') fields.sslKey = sslKey;
  if (host !== '') fields.host = host;
  return { ok: true, fields };
};

const normalizePropertyKey = (rawKey: string): string => rawKey.toLowerCase().replace(/[\s_-]+/g, '');

const parsePropertyConnection = (text: string): ParseConnectionResult => {
  const segments = text.includes(';') ? text.split(';') : text.split(/\s+(?=[A-Za-z][A-Za-z0-9 _.-]*=)/);
  const props = new Map<string, string>();
  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (segment === '') continue;
    const equality = segment.indexOf('=');
    if (equality <= 0) return { ok: false, error: 'The connection string could not be parsed' };
    const key = normalizePropertyKey(segment.slice(0, equality).trim());
    let value = segment.slice(equality + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    if (key !== '') props.set(key, value);
  }
  if (props.size === 0) return { ok: false, error: 'The connection string could not be parsed' };
  const fields: ParsedConnectionFields = {};
  let recognized = false;
  const hostValue = props.get('host') ?? props.get('hostname') ?? props.get('server') ?? props.get('servername') ?? props.get('datasource') ?? props.get('address');
  const rawServer = props.get('server') ?? props.get('servername') ?? props.get('datasource') ?? '';
  if (hostValue !== undefined && hostValue.trim() !== '') {
    recognized = true;
    let hostPart = hostValue.trim().replace(/^tcp:/i, '');
    const comma = hostPart.lastIndexOf(',');
    if (comma > 0) {
      const normalized = normalizedPortOf(hostPart.slice(comma + 1));
      if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
      fields.port = normalized.value;
      hostPart = hostPart.slice(0, comma).trim();
    }
    const backslash = hostPart.indexOf('\\');
    if (backslash > 0) hostPart = hostPart.slice(0, backslash);
    if (hostPart !== '') fields.host = hostPart;
  }
  const rawPort = props.get('port') ?? props.get('portnumber');
  if (rawPort !== undefined && rawPort.trim() !== '') {
    recognized = true;
    const normalized = normalizedPortOf(rawPort);
    if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
    fields.port = normalized.value;
  }
  for (const key of ['database', 'databasename', 'initialcatalog', 'dbname', 'db']) {
    const value = props.get(key);
    if (value !== undefined && value.trim() !== '') {
      recognized = true;
      fields.database = value.trim();
      break;
    }
  }
  for (const key of ['user', 'userid', 'username', 'uid', 'login']) {
    const value = props.get(key);
    if (value !== undefined && value.trim() !== '') {
      recognized = true;
      fields.username = value.trim();
      break;
    }
  }
  for (const key of ['password', 'pwd', 'pass']) {
    const value = props.get(key);
    if (value !== undefined && value !== '') {
      recognized = true;
      fields.password = value;
      break;
    }
  }
  const rawSsl = props.get('sslmode');
  if (rawSsl !== undefined) {
    const parsedSsl = parseSslModeValue(rawSsl);
    if (!parsedSsl.ok) return { ok: false, error: 'The connection string has an unsupported sslMode' };
    if (parsedSsl.value !== undefined) fields.sslMode = parsedSsl.value;
  }
  const rawRootCert = props.get('sslrootcert');
  if (rawRootCert !== undefined && rawRootCert.trim() !== '') fields.sslRootCert = rawRootCert.trim();
  const rawCert = props.get('sslcert');
  if (rawCert !== undefined && rawCert.trim() !== '') fields.sslCert = rawCert.trim();
  const rawKey = props.get('sslkey');
  if (rawKey !== undefined && rawKey.trim() !== '') fields.sslKey = rawKey.trim();
  const engineText = props.get('engine') ?? props.get('driver') ?? props.get('dbtype') ?? props.get('dbms');
  if (engineText !== undefined && engineText.trim() !== '') {
    const engine = engineFromText(engineText);
    if (engine === undefined) return { ok: false, error: 'The connection string uses an unsupported database type' };
    fields.engine = engine;
    recognized = true;
  }
  if (fields.engine === undefined) {
    const sqlLike = props.has('server') || props.has('servername') || props.has('datasource')
      || props.has('initialcatalog') || props.has('databasename') || props.has('integratedsecurity')
      || props.has('trustedconnection') || fields.port === '1433' || /^tcp:/i.test(rawServer);
    if (sqlLike) fields.engine = 'sqlserver';
  }
  if (!recognized) return { ok: false, error: 'The connection string could not be parsed' };
  return { ok: true, fields };
};

const parseSqlServerJdbc = (text: string): ParseConnectionResult => {
  const after = text.slice('jdbc:sqlserver://'.length);
  const semicolon = after.indexOf(';');
  const authority = semicolon === -1 ? after : after.slice(0, semicolon);
  const properties = semicolon === -1 ? '' : after.slice(semicolon + 1);
  if (authority.trim() === '') return { ok: false, error: 'The connection string needs a host' };
  let hostPart = authority.trim();
  let authorityPort = '';
  const colon = hostPart.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(hostPart.slice(colon + 1))) {
    authorityPort = hostPart.slice(colon + 1);
    hostPart = hostPart.slice(0, colon);
  }
  const backslash = hostPart.indexOf('\\');
  if (backslash > 0) hostPart = hostPart.slice(0, backslash);
  const base = parsePropertyConnection(`host=${hostPart};${authorityPort === '' ? '' : `port=${authorityPort};`}${properties}`);
  if (!base.ok) return base;
  base.fields.engine = 'sqlserver';
  if (base.fields.host === undefined || base.fields.host === '') return { ok: false, error: 'The connection string needs a host' };
  return base;
};

export const parseConnectionString = (raw: string): ParseConnectionResult => {
  const text = raw.trim();
  if (text === '') return { ok: false, error: 'The connection string is empty' };
  if (Buffer.byteLength(text, 'utf8') > MAX_CONNECTION_TEXT_BYTES) {
    return { ok: false, error: 'The connection string is too long' };
  }
  const withoutJdbc = /^jdbc:/i.test(text) ? text.slice(5) : text;
  if (/^sqlite:/i.test(withoutJdbc)) return parseSqliteConnection(withoutJdbc);
  if (/^jdbc:sqlserver:\/\//i.test(text)) return parseSqlServerJdbc(text);
  if (withoutJdbc.includes('://')) return parseUrlConnection(withoutJdbc);
  if (text.includes('=')) return parsePropertyConnection(text);
  return { ok: false, error: 'The connection string could not be parsed' };
};

