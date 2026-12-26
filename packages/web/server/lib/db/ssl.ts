import type { DbEngine, DbSslMode } from './types.js';

const BASE_SSL_MODES: readonly DbSslMode[] = ['', 'disable', 'require', 'verify-ca', 'verify-full'];
const VERIFY_FULL_SSL_MODES: readonly DbSslMode[] = ['', 'disable', 'require', 'verify-full'];
const CLIENT_CERT_SSL_MODES: readonly DbSslMode[] = ['require', 'verify-ca', 'verify-full'];

export const supportedSslModesFor = (engine: DbEngine): readonly DbSslMode[] => {
  if (engine === 'sqlite') return [''];
  if (engine === 'sqlserver' || engine === 'oracle' || engine === 'clickhouse') return VERIFY_FULL_SSL_MODES;
  return BASE_SSL_MODES;
};

export const sslModeIssueOf = (engine: DbEngine, sslMode: DbSslMode): string | null => {
  if (sslMode === '') return null;
  if (engine === 'sqlite') return 'SQLite does not use SSL';
  if (sslMode === 'prefer') return 'SSL mode prefer is not supported by dbhub; choose disable, require, verify-ca or verify-full';
  if (!supportedSslModesFor(engine).includes(sslMode)) {
    return `SSL mode ${sslMode} is not supported for ${engine}`;
  }
  return null;
};

export interface SslCertificateFields {
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
}

export const sslCertificateFieldsOf = (source: {
  sslRootCert?: string | undefined;
  sslCert?: string | undefined;
  sslKey?: string | undefined;
}): SslCertificateFields => {
  const result: SslCertificateFields = {};
  if (source.sslRootCert && source.sslRootCert.trim() !== '') result.sslRootCert = source.sslRootCert.trim();
  if (source.sslCert && source.sslCert.trim() !== '') result.sslCert = source.sslCert.trim();
  if (source.sslKey && source.sslKey.trim() !== '') result.sslKey = source.sslKey.trim();
  return result;
};

export const sslCertificateIssueOf = (input: {
  engine: DbEngine;
  sslMode: DbSslMode;
  sslRootCert?: string | undefined;
  sslCert?: string | undefined;
  sslKey?: string | undefined;
}): string | null => {
  const rootCert = (input.sslRootCert ?? '').trim();
  const cert = (input.sslCert ?? '').trim();
  const key = (input.sslKey ?? '').trim();
  if (input.engine === 'sqlite' && (rootCert !== '' || cert !== '' || key !== '')) {
    return 'SQLite does not use SSL certificates';
  }
  if ((rootCert !== '' || cert !== '' || key !== '') && input.engine !== 'postgresql') {
    return 'sslrootcert, sslcert and sslkey are only supported for PostgreSQL';
  }
  if (rootCert !== '' && input.sslMode !== 'verify-ca' && input.sslMode !== 'verify-full') {
    return 'sslrootcert requires sslmode verify-ca or verify-full';
  }
  if ((cert !== '') !== (key !== '')) {
    return cert !== '' ? 'sslCert requires sslKey' : 'sslKey requires sslCert';
  }
  if (cert !== '' && !CLIENT_CERT_SSL_MODES.includes(input.sslMode)) {
    return 'sslCert and sslKey require sslmode require, verify-ca or verify-full';
  }
  return null;
};

export const connectionSslIssueOf = (input: {
  engine: DbEngine;
  sslMode: DbSslMode;
  sslRootCert?: string | undefined;
  sslCert?: string | undefined;
  sslKey?: string | undefined;
}): string | null => {
  const modeIssue = sslModeIssueOf(input.engine, input.sslMode);
  if (modeIssue !== null) return modeIssue;
  return sslCertificateIssueOf(input);
};
