import { OPENCHAMBER_HOST_CALLBACK_URL, OPENCHAMBER_LOCALE_ENV, OPENCHAMBER_SERVICE_DATA_DIR } from '@openchamber/sdk';

import { isString } from '../guests/input-guards.js';
import { SERVICE_TOKEN_ENV } from '../guests/service-registry.js';

export type GuestServiceExtraEnv = (guest: { id: string }) => Record<string, string>;

const RESERVED_SERVICE_ENV_NAMES = new Set([
  'OPENCHAMBER_SERVICE_PORT',
  SERVICE_TOKEN_ENV,
  OPENCHAMBER_SERVICE_DATA_DIR,
  OPENCHAMBER_LOCALE_ENV,
  OPENCHAMBER_HOST_CALLBACK_URL,
  'OPENCHAMBER_SERVICE_SOCKETS',
  'ELECTRON_RUN_AS_NODE',
]);

export const buildGuestServiceEnv = ({
  inheritedEnv,
  guestId,
  port,
  token,
  dataDir,
  callbackUrl,
  locale = 'en',
  socketEnv = {},
  extraEnv = null,
}: {
  inheritedEnv: Record<string, string>;
  guestId: string;
  port: number | string;
  token: string;
  dataDir: string;
  callbackUrl: string;
  locale?: string;
  socketEnv?: Record<string, string>;
  extraEnv?: GuestServiceExtraEnv | null;
}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...inheritedEnv };
  const extra = extraEnv?.({ id: guestId }) ?? {};
  for (const [name, value] of Object.entries(extra)) {
    if (RESERVED_SERVICE_ENV_NAMES.has(name.toUpperCase())) continue;
    if (isString(value)) env[name] = value;
  }
  env.OPENCHAMBER_SERVICE_PORT = String(port);
  env[SERVICE_TOKEN_ENV] = token;
  env[OPENCHAMBER_SERVICE_DATA_DIR] = dataDir;
  env[OPENCHAMBER_LOCALE_ENV] = locale;
  env.ELECTRON_RUN_AS_NODE = '1';
  if (Object.keys(socketEnv).length > 0) {
    env.OPENCHAMBER_SERVICE_SOCKETS = JSON.stringify(socketEnv);
  }
  env[OPENCHAMBER_HOST_CALLBACK_URL] = callbackUrl;
  return env;
};
