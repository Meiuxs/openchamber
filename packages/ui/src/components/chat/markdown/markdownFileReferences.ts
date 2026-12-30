import { BLOCK_PATH_TOKEN_RE, localPathFromFileUrl, normalizeReferencePath, parseFileReference } from '../fileReferenceParser';
import { fileReferenceExists, findUniqueFileByName, isLookupableFilePath } from '../fileReferenceStat';
import { isFilePathWithinDirectory, isForeignNetworkPath, toAbsoluteFilePath } from '@/lib/path-utils';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { ConfirmedCodePath } from './streamdownCode';
import React from 'react';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { isBrowserClientRuntime, isDesktopLocalOriginActive, openDesktopPath } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { directoryKeyOn, locationOf } from '@/lib/locations/location';
import { traitsOf } from '@/lib/locations/traits';
import { toast } from '@/components/ui';
import { useUIStore } from '@/stores/useUIStore';
import { useMarkdownPresentation, type FileReferenceSource } from './MarkdownPresentationContext';
import { HighlightResultCache } from './highlightResultCache';
import { hasTextSelectionInside } from '@/lib/textSelection';
import { runNextTask } from '@/lib/timing/runNextTask';

const DRAG_START_DISTANCE_PX = 4;

const onUpstreamOf = (directory: string, path: string): string => {
  const place = locationOf(directory);
  return place.kind === 'node' && locationOf(path).kind === 'local' ? directoryKeyOn(place, path) : path;
};
let press: { reference: HTMLElement; tabIndex: string; x: number; y: number; dragged: boolean } | null = null;

/** A selection-ending click is consumed without navigating, as before migration. */
export function activateMarkdownFile(event: React.MouseEvent | React.KeyboardEvent | MouseEvent | KeyboardEvent, open: (external: boolean) => void): void {
  if ('key' in event && event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  if (!('key' in event)) {
    const pressed = event.detail > 0 && press && event.target instanceof Node && press.reference.contains(event.target) ? press : null;
    if (event.detail > 0) press = null;
    if (pressed && (pressed.dragged || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > DRAG_START_DISTANCE_PX)) return;
    if (event.currentTarget instanceof Element && hasTextSelectionInside(event.currentTarget.closest('[data-markdown-content]'))) return;
    if (pressed) {
      pressed.reference.setAttribute('tabindex', pressed.tabIndex);
      pressed.reference.focus({ preventScroll: true });
    }
  }
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  open(isMac ? event.metaKey : event.ctrlKey);
}

// Only lexical matches are cached globally. Resolution and existence remain
// directory/runtime-bound and continue through the caller's confirmation path.
export function releaseFileReferenceTabStop(event: React.PointerEvent | PointerEvent): void {
  press = null;
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  const reference = event.target.closest<HTMLElement>('[data-openchamber-file-link="true"][tabindex]');
  const tabIndex = reference?.getAttribute('tabindex');
  if (!reference || tabIndex == null) return;
  reference.removeAttribute('tabindex');
  const gesture = { reference, tabIndex, x: event.clientX, y: event.clientY, dragged: false };
  press = gesture;
  const track = (move: PointerEvent) => {
    if (move.pointerId === event.pointerId && Math.hypot(move.clientX - gesture.x, move.clientY - gesture.y) > DRAG_START_DISTANCE_PX) gesture.dragged = true;
  };
  const end = (done: PointerEvent) => {
    if (done.pointerId !== event.pointerId) return;
    window.removeEventListener('pointermove', track, true);
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    if (done.type === 'pointercancel' && press === gesture) press = null;
  };
  window.addEventListener('pointermove', track, true);
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  runNextTask(() => {
    if (reference.isConnected) reference.setAttribute('tabindex', tabIndex);
  });
}
const codePathCandidates = new HighlightResultCache<Array<{ raw: string; start: number }>>({ maxEntries: 64, maxBytes: 1024 * 1024 });

export function useOpenMarkdownFile() {
  const { directory } = useMarkdownPresentation();
  const apis = React.useContext(RuntimeAPIContext);
  const editor = apis?.editor;
  const isVSCode = apis?.runtime.isVSCode;
  const mobileActions = useMobileAppActions();
  return React.useCallback(async (raw: string, path?: string, external = false, inputKind: FileReferenceSource = 'path') => {
    const reference = resolveMarkdownFile(raw, directory, 'click', inputKind);
    if (!reference) return;
    const target = path ?? reference.resolvedPath;
    if (external && !traitsOf(directory).foreignDisk && isDesktopLocalOriginActive() && await openDesktopPath(target)) return;
    if (isVSCode && editor) { void editor.openFile(target, reference.line, reference.column); return; }
    const ui = useUIStore.getState();
    if (reference.line) ui.openContextFileAtLine(directory, target, reference.line, reference.column ?? 1);
    else ui.openContextFile(directory, target);
    // On the phone the viewer lives in the workspace drawer; the staged file
    // shows only once the drawer is open on Files (#5486).
    mobileActions?.openFiles();
  }, [directory, editor, isVSCode, mobileActions]);
}

/**
 * Opens the file a code reference in an item's text names: the path and folder
 * come resolved from the reference's link (`remarkCodeReferences`), so no
 * probing happens here. A line number lands on that line, like the chat's own
 * file references do.
 */
export function useOpenCodeReferenceFile() {
  const apis = React.useContext(RuntimeAPIContext);
  const editor = apis?.editor;
  const isVSCode = apis?.runtime.isVSCode;
  const mobileActions = useMobileAppActions();
  return React.useCallback((target: { path: string; directory: string; line: number | null }) => {
    if (isVSCode && editor) { void editor.openFile(target.path, target.line ?? undefined); return; }
    const ui = useUIStore.getState();
    if (target.line !== null) ui.openContextFileAtLine(target.directory, target.path, target.line, 1);
    else ui.openContextFile(target.directory, target.path);
    mobileActions?.openFiles();
  }, [editor, isVSCode, mobileActions]);
}

// A `file:` link the click rules do not take as a file is usually a folder.
// It opens in the system file manager, as "Reveal in Finder" in the Files
// tree does, and on the runtimes where that tree offers it: not in VS Code,
// which mounts no Files tree (#5521).
export function useRevealMarkdownPath(): ((path: string) => void) | null {
  const apis = React.useContext(RuntimeAPIContext);
  const { t } = useI18n();
  const files = apis?.files;
  const platform = apis?.runtime.platform;
  return React.useMemo(() => {
    const reveal = files?.revealPath?.bind(files);
    if (!reveal || !platform || platform === 'vscode' || isBrowserClientRuntime(platform)) return null;
    return (path: string) => {
      void reveal(path).catch(() => {
        toast.error(t('sidebarFilesTree.toast.revealFailed'));
      });
    };
  }, [files, platform, t]);
}

const KNOWN_FILE_BASENAMES = new Set(['dockerfile', 'makefile', 'readme', 'license', '.env', '.gitignore', '.npmrc']);

// Clicks keep the broad rules so a file-looking link never falls through to
// its target="_blank" default (#3858). Probes are automatic and skip emails
// handles and digit-leading suffixes such as `user@gmail.com`, `v1.2.3` or `93.00`.
type FileReferencePurpose = 'probe' | 'click';

const isLikelyFilePath = (path: string, purpose: FileReferencePurpose, explicitHref: boolean): boolean => {
  if (!path) return false;
  if (!explicitHref && (path.startsWith('--') || path.includes('://') || /[<>]/.test(path) || /\s{2,}/.test(path))) return false;
  // An `@` without a slash is an email or a handle; with one it is usually a
  // scoped package or pnpm path (`node_modules/@types/node/index.d.ts`).
  if (!explicitHref && purpose === 'probe' && path.includes('@') && !path.includes('/')) return false;
  const normalized = normalizeReferencePath(path);
  const name = normalized.split('/').filter(Boolean).pop() ?? '';
  if (!name || name === '.' || name === '..') return false;
  const lower = name.toLowerCase();
  if (KNOWN_FILE_BASENAMES.has(lower) || (lower.startsWith('.') && lower.length > 1)) return true;
  if (name.endsWith('.')) return false;
  return purpose === 'click' ? /\.[A-Za-z0-9_-]{1,16}$/.test(name) : /\.[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(name);
};

function decodeReferencePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function resolveMarkdownFile(raw: string, directory: string, purpose: FileReferencePurpose = 'probe', inputKind: FileReferenceSource = 'path') {
  // Most code tokens are paths, not URLs. Avoid constructing and throwing a URL
  // for every ordinary identifier/path in a highlighted fence.
  const fileUrl = /^\s*file:/i.test(raw);
  const reference = parseFileReference(fileUrl ? localPathFromFileUrl(raw) ?? raw : raw);
  const explicitHref = inputKind === 'href' && !fileUrl;
  if (reference && explicitHref) {
    // Check schemes before decoding so encoded :// inside a local path stays local.
    if (reference.path.startsWith('//') || (/^[A-Za-z][A-Za-z\d+.-]*:/.test(reference.path) && !/^[A-Za-z]:[\\/]/.test(reference.path))) return null;
    // Parse suffixes before decoding: an escaped #, ; or : belongs to the filename.
    reference.path = decodeReferencePath(reference.path);
  }
  if (!reference || !directory || !isLikelyFilePath(reference.path, purpose, explicitHref)) return null;
  const path = toAbsoluteFilePath(directory, reference.path, { preserveWhitespace: explicitHref });
  return path && !isForeignNetworkPath(path, directory) ? { ...reference, resolvedPath: onUpstreamOf(directory, path) } : null;
}

async function confirmMarkdownFile(raw: string, directory: string, inputKind: FileReferenceSource = 'path'): Promise<string | null> {
  const reference = resolveMarkdownFile(raw, directory, 'probe', inputKind);
  if (!reference) return null;
  if (!isFilePathWithinDirectory(reference.resolvedPath, directory)) return reference.resolvedPath;
  if (await fileReferenceExists(reference.resolvedPath, directory)) return reference.resolvedPath;
  if (!isLookupableFilePath(reference.path)) return null;
  return findUniqueFileByName(reference.path, directory);
}

export function createMarkdownFileConfirmer(directory: string, runtimeKey: string, isVSCode: boolean, enabled: boolean) {
  const results = new Map<string, Promise<string | null>>();
  return (source: string, inputKind: FileReferenceSource = 'path'): Promise<string | null> => {
    if (!enabled || !resolveMarkdownFile(source, directory, 'probe', inputKind) || getRuntimeKey() !== runtimeKey) {
      return Promise.resolve(null);
    }
    const key = `${inputKind}:${source}`;
    const existing = results.get(key);
    if (existing) return existing;
    if (results.size >= (isVSCode ? 40 : 80)) return Promise.resolve(null);
    const request = confirmMarkdownFile(source, directory, inputKind).then(
      (path) => getRuntimeKey() === runtimeKey ? path : null,
    );
    results.set(key, request);
    return request;
  };
}

export async function confirmCodePaths(code: string, directory: string, limit: number, confirm: (raw: string) => Promise<string | null> = (raw) => confirmMarkdownFile(raw, directory)): Promise<ConfirmedCodePath[]> {
  if (code.length > 200_000) return [];
  let matches = codePathCandidates.get(code);
  if (!matches) {
    matches = Array.from(code.matchAll(BLOCK_PATH_TOKEN_RE), (match) => ({ raw: match[0], start: match.index }));
    const bytes = code.length * 2 + matches.reduce((sum, match) => sum + match.raw.length * 2 + 32, 0);
    if (bytes <= 1024 * 1024) codePathCandidates.set(code, matches, bytes);
  }
  const candidates = matches.filter((match) => resolveMarkdownFile(match.raw, directory)).slice(0, limit);
  const confirmed = await Promise.all(candidates.map(async (match) => {
    const path = await confirm(match.raw);
    return path ? { start: match.start, end: match.start + match.raw.length, raw: match.raw, path } : null;
  }));
  return confirmed.filter((value): value is ConfirmedCodePath => value !== null);
}
