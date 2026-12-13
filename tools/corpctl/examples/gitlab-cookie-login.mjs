#!/usr/bin/env node
/**
 * Example `auth.type: "login"` helper for a self-hosted GitLab.
 *
 * Signs in with a username and password through the web form and prints the
 * resulting session cookie, which corpctl stores and sends as `Cookie`.
 * GitLab's API v4 accepts `_gitlab_session` for authentication.
 *
 * Contract (see tools/corpctl/DOCUMENTATION.md, `login`):
 *   stdout  the cookie header value, and nothing else
 *   stderr  diagnostics; corpctl discards it
 *   exit    0 success, 2 configuration, 3 rejected, 5 network/HTTP
 *
 * Environment:
 *   GITLAB_BASE_URL        https://gitlab.corp.example (required)
 *   GITLAB_USERNAME        service account login (required)
 *   GITLAB_PASSWORD        password (required unless GITLAB_PASSWORD_FILE)
 *   GITLAB_PASSWORD_FILE   file containing the password
 *   GITLAB_OTP             current 6-digit code when the account has 2FA
 *   GITLAB_TOTP_SECRET     base32 TOTP secret; generates the code unattended
 *
 * Self-signed internal CA: start corpctl with NODE_EXTRA_CA_CERTS pointing at
 * the CA bundle. This script never disables certificate checks.
 */

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TIMEOUT_MS = 20000;
const SESSION_COOKIE = '_gitlab_session';

class LoginError extends Error {
  constructor(exitCode) {
    super('login helper failed');
    this.exitCode = exitCode;
  }
}

const fail = (code, message) => {
  process.stderr.write(`gitlab-cookie-login: ${message}\n`);
  // Throw instead of process.exit(): exiting while undici still owns a socket
  // aborts the process on Windows.
  throw new LoginError(code);
};

const setting = (name) => {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
};

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input) {
  const clean = input.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('GITLAB_TOTP_SECRET is not valid base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 30s, 6 digits) for unattended re-login. */
function totpFromSecret(secret) {
  if (!secret) return '';
  try {
    const key = base32Decode(secret);
    const counter = Math.floor(Date.now() / 1000 / 30);
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac('sha1', key).update(message).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000;
    return String(code).padStart(6, '0');
  } catch {
    return '';
  }
}

function readCredentials() {
  const base = setting('GITLAB_BASE_URL').replace(/\/+$/, '');
  const username = setting('GITLAB_USERNAME');
  let password = setting('GITLAB_PASSWORD');
  const passwordFile = setting('GITLAB_PASSWORD_FILE');
  const otp = setting('GITLAB_OTP') || totpFromSecret(setting('GITLAB_TOTP_SECRET'));

  if (!base || !username || (!password && !passwordFile)) {
    fail(2, 'GITLAB_BASE_URL, GITLAB_USERNAME and GITLAB_PASSWORD (or GITLAB_PASSWORD_FILE) are required');
  }
  if (!/^https?:\/\//i.test(base)) {
    fail(2, 'GITLAB_BASE_URL must be an absolute http(s) URL');
  }
  if (!password) {
    try {
      password = readFileSync(passwordFile, 'utf8').split(/\r?\n/, 1)[0].trim();
    } catch {
      fail(2, 'GITLAB_PASSWORD_FILE could not be read');
    }
    if (!password) fail(2, 'GITLAB_PASSWORD_FILE is empty');
  }

  return { base, username, password, otp };
}

const jar = new Map();

function absorbCookies(response) {
  const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const line of lines) {
    const pair = line.split(';', 1)[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

function cookieHeader() {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function request(url, options = {}) {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...options,
    });
    absorbCookies(response);
    return response;
  } catch (error) {
    const host = new URL(url).host;
    fail(5, `request to ${host} failed: ${error.message}`);
  }
}

function decodeEntities(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

/** The Rails CSRF token, from the sign-in form or the page meta tag. */
function csrfToken(html) {
  const input = html.match(/<input[^>]*name="authenticity_token"[^>]*>/i);
  if (input) {
    const value = input[0].match(/value="([^"]*)"/i);
    if (value) return decodeEntities(value[1]);
  }
  const meta = html.match(/<meta[^>]*name="csrf-token"[^>]*content="([^"]*)"/i);
  return meta ? decodeEntities(meta[1]) : null;
}

const isRedirect = (response) => response.status >= 300 && response.status < 400;

function redirectTarget(response) {
  return (response.headers.get('location') ?? '').trim();
}

async function pageHtml(response) {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function finish(success, failureMessage = 'GitLab rejected the username or password') {
  if (!success) {
    fail(3, failureMessage);
  }
  const session = jar.get(SESSION_COOKIE);
  if (!session) {
    fail(3, `sign-in redirected but no ${SESSION_COOKIE} cookie was returned`);
  }
  process.stdout.write(`${SESSION_COOKIE}=${session}\n`);
}

async function main({ base, username, password, otp }) {
  const signInUrl = `${base}/users/sign_in`;
  const page = await request(signInUrl);
  if (isRedirect(page)) {
    // An existing proxy or SSO in front of GitLab can redirect before login.
    fail(3, `expected the sign-in page but was redirected to ${redirectTarget(page) || 'another URL'}`);
  }
  if (page.status !== 200) {
    fail(5, `sign-in page returned HTTP ${page.status}`);
  }

  const token = csrfToken(await pageHtml(page));
  if (!token) {
    fail(3, 'the sign-in page did not contain a CSRF token');
  }

  const form = new URLSearchParams({
    authenticity_token: token,
    'user[login]': username,
    'user[password]': password,
    'user[remember_me]': '0',
  });
  const login = await request(signInUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: cookieHeader(),
      origin: base,
      referer: signInUrl,
    },
    body: form.toString(),
  });

  const target = redirectTarget(login);
  if (isRedirect(login) && !target.includes('/users/sign_in')) {
    finish(true);
    return;
  }

  if (login.status === 200) {
    const html = await pageHtml(login);
    if (html.includes('user[otp_attempt]')) {
      if (!otp) {
        fail(3, 'this account requires two-factor authentication; set GITLAB_OTP to the current code and retry');
      }
      const secondToken = csrfToken(html) ?? token;
      const otpForm = new URLSearchParams({
        authenticity_token: secondToken,
        'user[otp_attempt]': otp,
      });
      const verified = await request(signInUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: cookieHeader(),
          origin: base,
          referer: signInUrl,
        },
        body: otpForm.toString(),
      });
      const verifiedTarget = redirectTarget(verified);
      finish(
        isRedirect(verified) && !verifiedTarget.includes('/users/sign_in'),
        'GitLab rejected the two-factor code; set GITLAB_OTP to a current code (or GITLAB_TOTP_SECRET) and retry',
      );
      return;
    }
  }

  finish(false);
}

try {
  await main(readCredentials());
} catch (error) {
  if (error instanceof LoginError) {
    process.exitCode = error.exitCode;
  } else {
    process.stderr.write(`gitlab-cookie-login: unexpected error: ${error?.message ?? error}
`);
    process.exitCode = 1;
  }
}
