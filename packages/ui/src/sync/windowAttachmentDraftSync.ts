import { isElectronShell } from '@/lib/desktop';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import { keepFromBefore } from './start-chat';
import { readWindowAttachmentDraft, saveWindowAttachmentDrafts, type WindowAttachmentEdit } from './windowAttachmentDrafts';

const NO_ATTACHMENTS: AttachedFile[] = [];
const restoredWindowDrafts = new Set<string>();
const pendingWindowAttachmentReads = new Map<string, Promise<void>>();
const windowAttachmentEdits = new Map<string, WindowAttachmentEdit>();
let hydratingWindowAttachments = false;

type WindowAttachmentDraftSnapshot = {
    attachmentDraftKey: string | null;
    attachmentDrafts: ReadonlyMap<string, AttachedFile[]>;
    attachedFiles: AttachedFile[];
};

type WindowAttachmentDraftStore = {
    getState: () => WindowAttachmentDraftSnapshot;
    subscribe: (listener: (state: WindowAttachmentDraftSnapshot, previous: WindowAttachmentDraftSnapshot) => void) => () => void;
};

const recordAttachmentChanges = (key: string, before: AttachedFile[], after: AttachedFile[]) => {
    if (before === after) return;
    const oldFiles = new Map(before.map((file) => [file.id, file]));
    const changes = new Map(windowAttachmentEdits.get(key)?.files);
    for (const file of after) {
        if (oldFiles.get(file.id) !== file) changes.set(file.id, file);
        oldFiles.delete(file.id);
    }
    for (const id of oldFiles.keys()) changes.set(id, null);
    if (changes.size) windowAttachmentEdits.set(key, { clear: windowAttachmentEdits.get(key)?.clear ?? false, files: changes });
};

export const hydrateWindowAttachmentDraft = (key: string, currentFiles: () => AttachedFile[], applyRestored: (files: AttachedFile[]) => void) => {
    if (!isElectronShell() || restoredWindowDrafts.has(key) || pendingWindowAttachmentReads.has(key)) return;
    const restore = readWindowAttachmentDraft(key).then((stored) => {
        if (restoredWindowDrafts.has(key)) return;
        restoredWindowDrafts.add(key);
        hydratingWindowAttachments = true;
        try {
            const names = new Set(currentFiles().map((file) => file.filename.toLowerCase()));
            applyRestored(keepFromBefore(stored.filter((file) => !names.has(file.filename.toLowerCase()))));
        } finally {
            hydratingWindowAttachments = false;
        }
    }).catch(() => undefined);
    pendingWindowAttachmentReads.set(key, restore);
    void restore.finally(() => pendingWindowAttachmentReads.delete(key));
};

export const recordWindowAttachmentClear = (key: string) => {
    if (!isElectronShell()) return;
    restoredWindowDrafts.add(key);
    windowAttachmentEdits.set(key, { clear: true, files: new Map() });
};

export const installWindowAttachmentDraftSync = (store: WindowAttachmentDraftStore) => {
    if (!('window' in globalThis)) return;
    store.subscribe((state, previous) => {
        if (!isElectronShell() || hydratingWindowAttachments || state.attachmentDraftKey !== previous.attachmentDraftKey) return;
        if (state.attachmentDraftKey) recordAttachmentChanges(state.attachmentDraftKey, previous.attachedFiles, state.attachedFiles);
        if (state.attachmentDrafts === previous.attachmentDrafts) return;
        for (const key of new Set([...state.attachmentDrafts.keys(), ...previous.attachmentDrafts.keys()])) {
            recordAttachmentChanges(key, previous.attachmentDrafts.get(key) ?? NO_ATTACHMENTS, state.attachmentDrafts.get(key) ?? NO_ATTACHMENTS);
        }
    });
    window.addEventListener('openchamber:flush-persisted-state', (event) => {
        if (!isElectronShell() || !(event instanceof CustomEvent) || !(event.detail?.waitUntil instanceof Function)) return;
        const edits = new Map(windowAttachmentEdits);
        event.detail.waitUntil(saveWindowAttachmentDrafts(edits).then(() => {
            for (const [key, edit] of edits) if (windowAttachmentEdits.get(key) === edit) windowAttachmentEdits.delete(key);
        }));
    });
};
