import { expect, test } from 'vitest';

import {
  assessDbhubVersion,
  dbhubPackageSpecOf,
  normalizeDbhubVersion,
} from './runtime.js';

test('an empty version defaults to the pinned tested version', () => {
  expect(normalizeDbhubVersion(undefined)).toBe('2.2.0');
  expect(normalizeDbhubVersion('')).toBe('2.2.0');
  expect(normalizeDbhubVersion('  ')).toBe('2.2.0');
  expect(normalizeDbhubVersion(' 2.1.0 ')).toBe('2.1.0');
  expect(normalizeDbhubVersion('latest')).toBe('latest');
});

test('a pinned version maps to a pinned npm spec and latest stays unpinned', () => {
  expect(dbhubPackageSpecOf('2.2.0')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.2.0' });
  expect(dbhubPackageSpecOf('')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.2.0' });
  expect(dbhubPackageSpecOf('latest')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(dbhubPackageSpecOf('2.1.0-beta.1')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0-beta.1' });
  expect(dbhubPackageSpecOf('2.1; rm -rf /').ok).toBe(false);
});

test('the tested version needs no assessment warning', () => {
  expect(assessDbhubVersion('2.2.0', { readonly: true, ssh: false })).toEqual({ ok: true });
  expect(assessDbhubVersion('', { readonly: true, ssh: true })).toEqual({ ok: true });
});

test('versions below 1.0.0 are rejected', () => {
  const result = assessDbhubVersion('0.9.9', { readonly: false, ssh: false });
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/1\.0\.0/);
});

test('readonly and ssh require dbhub 1.4.0 or newer', () => {
  const readonly = assessDbhubVersion('1.3.9', { readonly: true, ssh: false });
  expect(readonly.ok).toBe(false);
  expect(readonly.error).toMatch(/readonly/);
  expect(readonly.error).toMatch(/1\.4\.0/);

  const ssh = assessDbhubVersion('1.2.0', { readonly: false, ssh: true });
  expect(ssh.ok).toBe(false);
  expect(ssh.error).toMatch(/SSH/);

  const both = assessDbhubVersion('1.0.0', { readonly: true, ssh: true });
  expect(both.ok).toBe(false);
  expect(both.error).toMatch(/readonly/);
  expect(both.error).toMatch(/SSH/);

  const prerelease = assessDbhubVersion('1.4.0-beta.1', { readonly: true, ssh: false });
  expect(prerelease.ok).toBe(false);
});

test('old versions are a warning when readonly and ssh are not used', () => {
  const result = assessDbhubVersion('1.2.0', { readonly: false, ssh: false });
  expect(result.ok).toBe(true);
  expect(result.warning).toMatch(/2\.2\.0/);
});

test('untested versions warn instead of failing', () => {
  const result = assessDbhubVersion('2.1.0', { readonly: true, ssh: false });
  expect(result.ok).toBe(true);
  expect(result.warning).toMatch(/not been tested/);

  const latest = assessDbhubVersion('latest', { readonly: true, ssh: false });
  expect(latest.ok).toBe(true);
  expect(latest.warning).toMatch(/latest/);
});

test('an invalid version is rejected', () => {
  const result = assessDbhubVersion('2.1; rm -rf /', { readonly: false, ssh: false });
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/Invalid dbhub version/);
});
