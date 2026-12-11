import dns from 'node:dns/promises';
import net from 'node:net';

import { allowUnlistedExtensionSources, allowedInsecureGitOrigins, isEnterpriseMode } from '../enterprise-mode.js';
import type { AddressLookup, ResolvedAddress } from '../guests/clone.js';

export type InstallTrust = { mode: 'strict' | 'open'; origins: Set<string>; hosts: Set<string> };
type InstallPolicyOptions = Parameters<typeof allowedInsecureGitOrigins>[0];
type HttpsGitUrlCheck = (value: string) => boolean;
type InstallAddressResolver = (hostname: string, lookup?: AddressLookup) => Promise<ResolvedAddress[] | null>;

const PRIVATE_IPV4 = [
  /^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

const defaultLookup: AddressLookup = (name, options) => dns.lookup(name, options);

const ipv6Groups = (host: string): number[] | null => {
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const [head, tail = ''] = halves;
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0) return null;
  const groups = [...headGroups, ...Array(missing).fill('0'), ...tailGroups];
  if (groups.length !== 8) return null;
  return groups.map((group) => (/^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : -1));
};

const isReservedIPv6 = (host: string): boolean => {
  if (host.startsWith('fe80:') || host.startsWith('::ffff:')) return true;
  const groups = ipv6Groups(host);
  if (!groups || groups.some((group) => group < 0)) return true;
  if (groups[4] === 0 && groups[5] === 0xffff) return true;
  return groups.slice(0, 7).every((group) => group === 0) && (groups[7] === 0 || groups[7] === 1);
};

const isPublicHostname = (hostname: string) => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  const version = net.isIP(host);
  if (version === 4) {
    return !PRIVATE_IPV4.some((pattern) => pattern.test(host));
  }
  if (version === 6) {
    return !(host.startsWith('fc') || host.startsWith('fd')) && !isReservedIPv6(host);
  }
  return host.includes('.');
};

const isLocalOnlyHost = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return true;
  const version = net.isIP(host);
  if (version === 4) return /^127\./.test(host) || /^0\./.test(host) || /^169\.254\./.test(host);
  if (version === 6) return isReservedIPv6(host);
  return false;
};

const isTrustedHost = (hostname: string, trust: InstallTrust): boolean => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return trust.hosts.has(host) && !isLocalOnlyHost(host);
};

const isInstallHostname = (hostname: string, trust: InstallTrust): boolean => (
  isPublicHostname(hostname) || isTrustedHost(hostname, trust)
);

export const installTrust = (policyOptions?: InstallPolicyOptions): InstallTrust => {
  if (!isEnterpriseMode(policyOptions) || allowUnlistedExtensionSources(policyOptions)) {
    return { mode: 'open', origins: new Set(), hosts: new Set() };
  }
  const origins = allowedInsecureGitOrigins(policyOptions);
  const hosts = new Set<string>();
  for (const origin of origins) {
    hosts.add(new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase());
  }
  return { mode: 'strict', origins, hosts };
};

export const isInstallableUrl = (value: string, trust: InstallTrust, isHttpsGitUrl: HttpsGitUrlCheck): boolean => {
  if (trust.mode === 'open') {
    return isHttpsGitUrl(value);
  }
  try {
    const parsed = new URL(value);
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.protocol === 'https:') return isInstallHostname(parsed.hostname, trust);
    if (parsed.protocol === 'http:') return trust.origins.has(parsed.origin) && !isLocalOnlyHost(parsed.hostname);
    return false;
  } catch {
    return false;
  }
};

const strictAddressesOf = async (hostname: string, lookup: AddressLookup | undefined, trust: InstallTrust): Promise<ResolvedAddress[] | null> => {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!isInstallHostname(host, trust)) {
    return null;
  }
  const trusted = !isPublicHostname(host);
  const acceptable = (address: string) => (trusted ? !isLocalOnlyHost(address) : isPublicHostname(address));
  const literal = net.isIP(host);
  if (literal) {
    return [{ address: host, family: literal === 6 ? 6 : 4 }];
  }
  try {
    const addresses = await (lookup ?? defaultLookup)(host, { all: true });
    if (addresses.length === 0 || !addresses.every((entry) => acceptable(entry.address))) {
      return null;
    }
    return addresses.map((entry) => ({ address: entry.address, family: net.isIP(entry.address) === 6 ? 6 : 4 }));
  } catch {
    return null;
  }
};

export const publicAddressesOf = (hostname: string, lookup: AddressLookup, trust: InstallTrust, resolveInstallAddresses: InstallAddressResolver): Promise<ResolvedAddress[] | null> => (
  trust.mode === 'open'
    ? resolveInstallAddresses(hostname.replace(/^\[|\]$/g, ''), lookup)
    : strictAddressesOf(hostname, lookup, trust)
);

const httpTarget = (value: string): { hostname: string; port: string } | null => {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { hostname: parsed.hostname, port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80') };
  } catch {
    return null;
  }
};

export const gitNetworkArgs = async (url: string, lookup: AddressLookup | undefined, trust: InstallTrust, isHttpsGitUrl: HttpsGitUrlCheck) => {
  const target = httpTarget(url);
  if (target === null) {
    return [];
  }
  if (trust.mode === 'open') {
    return isHttpsGitUrl(url) ? ['-c', 'http.followRedirects=false'] : [];
  }
  if (!isInstallableUrl(url, trust, isHttpsGitUrl)) {
    return null;
  }
  const addresses = await strictAddressesOf(target.hostname, lookup, trust);
  if (!addresses) {
    return null;
  }
  return [
    '-c', 'http.followRedirects=false',
    '-c', `http.curloptResolve=${target.hostname}:${target.port}:${addresses.map((entry) => entry.address).join(',')}`,
  ];
};

export const strictSshHostAllowed = (hostname: string, trust: InstallTrust): boolean => {
  if (!/^[A-Za-z0-9.-]+$/.test(hostname) && !net.isIP(hostname.replace(/^\[|\]$/g, ''))) return false;
  return isInstallHostname(hostname, trust);
};

export const sshAddressAllowed = (hostname: string, lookup: AddressLookup | undefined, trust: InstallTrust): Promise<boolean> => (
  trust.mode === 'strict'
    ? strictAddressesOf(hostname, lookup, trust).then((addresses) => addresses !== null)
    : Promise.resolve(true)
);

export const isInstallableZipUrl = (value: string, trust: InstallTrust, isHttpsGitUrl: HttpsGitUrlCheck): boolean => {
  if (!isInstallableUrl(value, trust, isHttpsGitUrl)) {
    return false;
  }
  try {
    return new URL(value).pathname.toLowerCase().endsWith('.zip');
  } catch {
    return false;
  }
};
