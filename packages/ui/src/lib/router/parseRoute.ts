import {
  type RouteState,
  type RouteTab,
  VALID_TABS,
  VALID_SETTINGS_SECTIONS,
  ROUTE_PARAMS,
} from './types';
import { isLinkIdentifier } from './messageFocus';

/**
 * Parse the current URL search parameters into a RouteState.
 * Returns null values for any parameter that is missing or invalid.
 */
export function parseRoute(searchParams?: URLSearchParams): RouteState {
  const params = searchParams ?? getSearchParams();

  return {
    sessionId: parseSessionId(params),
    messageId: parseMessageId(params),
    tab: parseTab(params),
    settingsPath: parseSettingsPath(params),
    diffFile: parseDiffFile(params),
    reference: parseReference(params),
    trackerItem: parseTrackerItem(params),
    workflowRunId: parseSessionId(params) || parseWorkflowDirectory(params) ? params.get(ROUTE_PARAMS.WORKFLOW_RUN)?.trim() || null : null,
    workflowRunDirectory: parseSessionId(params) ? null : parseWorkflowDirectory(params),
  };
}

function parseTrackerItem(params: URLSearchParams): RouteState['trackerItem'] {
  const url = params.get(ROUTE_PARAMS.ITEM)?.trim() ?? '';
  if (!url) {
    return null;
  }
  return {
    url,
    directory: params.get(ROUTE_PARAMS.ITEM_DIRECTORY)?.trim() || null,
    newTab: params.get(ROUTE_PARAMS.ITEM_TAB) === '1',
  };
}

/**
 * Safely get URLSearchParams from the current location.
 */
function getSearchParams(): URLSearchParams {
  if (typeof window === 'undefined') {
    return new URLSearchParams();
  }

  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

function parseWorkflowDirectory(params: URLSearchParams): string | null {
  return params.get(ROUTE_PARAMS.WORKFLOW_DIRECTORY)?.trim() || null;
}

/**
 * Parse session ID from URL parameters.
 * Returns null if missing or empty.
 */
function parseSessionId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.SESSION);
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value.trim();
}

/**
 * Parse the linked message from URL parameters. It only means something next
 * to a session, and IDs outside the plain identifier alphabet are rejected.
 */
function parseMessageId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.MESSAGE)?.trim() ?? '';
  if (!parseSessionId(params) || !isLinkIdentifier(value)) {
    return null;
  }
  return value;
}

/**
 * Parse main tab from URL parameters.
 * Returns null if missing or invalid.
 */
function parseTab(params: URLSearchParams): RouteTab | null {
  const value = params.get(ROUTE_PARAMS.TAB);
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase().trim() as RouteTab;
  if (VALID_TABS.includes(normalized)) {
    return normalized;
  }

  return null;
}

/**
 * Parse settings target from URL parameters.
 * Returns null if missing/empty.
 */
function parseSettingsPath(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.SETTINGS);
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase().trim();

  if (normalized.length === 0) {
    return null;
  }

  // Handle common aliases
  if (normalized === 'openchamber' || normalized === 'general' || normalized === 'preferences') {
    return 'home';
  }

  // Keep legacy section ids as-is (mapping happens at apply time).
  if ((VALID_SETTINGS_SECTIONS as readonly string[]).includes(normalized)) {
    return normalized;
  }

  return normalized;
}

/**
 * Parse diff file path from URL parameters.
 * Returns null if missing or empty.
 */
function parseDiffFile(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.FILE);
  if (!value || value.trim().length === 0) {
    return null;
  }

  // URL decode the file path
  try {
    return decodeURIComponent(value.trim());
  } catch {
    // If decoding fails, return the raw value
    return value.trim();
  }
}

/**
 * The item link a `?reference=` deep link names. Only http(s): the value ends
 * up as a tab's target, and anything else (`javascript:`, `data:`) is not a
 * link this app can show. Anything unreadable reads as absent.
 */
function parseReference(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.REFERENCE)?.trim() ?? '';
  if (!value || value.length > 2048) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Check if the current URL has any route parameters.
 */
export function hasRouteParams(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    return (
      params.has(ROUTE_PARAMS.SESSION) ||
      params.has(ROUTE_PARAMS.WORKFLOW_DIRECTORY) ||
      params.has(ROUTE_PARAMS.TAB) ||
      params.has(ROUTE_PARAMS.SETTINGS) ||
      params.has(ROUTE_PARAMS.FILE) ||
      params.has(ROUTE_PARAMS.REFERENCE) ||
      params.has(ROUTE_PARAMS.ITEM)
    );
  } catch {
    return false;
  }
}
