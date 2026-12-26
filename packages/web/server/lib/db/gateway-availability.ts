export interface DbGatewayAvailability {
  available: boolean;
  reason?: string;
}

const AVAILABLE: DbGatewayAvailability = { available: true };
let current: DbGatewayAvailability = AVAILABLE;

export const setDbGatewayAvailability = (availability: DbGatewayAvailability): void => {
  if (availability.available) {
    current = AVAILABLE;
    return;
  }
  current = availability.reason === undefined
    ? { available: false }
    : { available: false, reason: availability.reason };
};

export const getDbGatewayAvailability = (): DbGatewayAvailability => ({ ...current });

export const isVirtualProjectDirectory = (directory: string): boolean => {
  const normalized = directory.replace(/\\/g, '/');
  return /^\/nodes(\/|$)/.test(normalized) || /^\/spaces(\/|$)/.test(normalized);
};

export const dbGatewayAvailabilityFor = (directory: string | null | undefined): DbGatewayAvailability => {
  if (directory) {
    const normalized = directory.replace(/\\/g, '/');
    if (/^\/nodes(\/|$)/.test(normalized)) return { available: false, reason: 'Node projects' };
    if (/^\/spaces(\/|$)/.test(normalized)) return { available: false, reason: 'Isolated spaces' };
  }
  return getDbGatewayAvailability();
};

export const availabilityFromRuntimeOptions = (options: {
  isExternalOpenCode: () => boolean;
  skipOpenCodeStart: () => boolean;
}): DbGatewayAvailability => {
  if (options.isExternalOpenCode()) return { available: false, reason: 'external OpenCode' };
  if (options.skipOpenCodeStart()) return { available: false, reason: 'OpenCode not managed' };
  return AVAILABLE;
};
