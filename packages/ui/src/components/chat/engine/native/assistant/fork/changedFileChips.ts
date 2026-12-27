import { createElement } from 'react';
import { getFileTypeIconHref } from '@/lib/fileTypeIcons';
import { hasTextSelectionInside } from '@/lib/textSelection';
import type { TurnChangedFile } from '../../../../lib/turns/types';
import { dispatchRowExpand } from '../../../../lib/scroll/timelineScrollIntent';
import { CHANGED_FILE_CHIP_LIMIT, getDisplayFileName } from '../../../../message/body/changedFileChip';
import {
    CHANGED_FILES_CARD_CLASS_NAME, CHANGED_FILES_HEADER_CLASS_NAME, CHANGED_FILES_HEADER_LABEL_CLASS_NAME,
    CHANGED_FILES_MORE_CLASS_NAME, CHANGED_FILES_MORE_ICON_WRAP_CLASS_NAME, CHANGED_FILES_ROWS_CLASS_NAME,
    CHANGED_FILE_ROW_BUTTON_CLASS_NAME, CHANGED_FILE_ROW_CLASS_NAME, CHANGED_FILE_ROW_COUNTS_CLASS_NAME,
    CHANGED_FILE_ROW_NAME_CLASS_NAME, CHANGED_FILE_ROW_STATIC_CLASS_NAME, CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME,
    changedFilesHeaderKey, changedFilesTotals,
} from '../../../../message/body/fork/changedFilesCardParts';
import { canExpandChangedFile, TurnFileInlineDiff } from '../../../../message/body/fork/turnFileInlineDiff';
import { createTurnDiffRequestCache } from '../../../../message/body/fork/turnFileDiffRequest';
import { el, iconElement, islandHost, patchChildren, syncAttribute, syncChildren } from '../../dom';
import type { IslandHandle } from '../../islandHub';
import type { NativeContext } from '../../types';

interface RowEntry {
    signature: string;
    node: HTMLElement;
    toggle?: HTMLButtonElement;
}

interface PanelEntry {
    wrapper: HTMLElement;
    host: HTMLElement;
    handle: IslandHandle;
}

interface ChangedFileChipsOptions {
    context: () => NativeContext;
    canOpen: () => boolean;
    inlineTurnId: () => string | undefined;
    repaint: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export const createChangedFileChips = (options: ChangedFileChipsOptions) => {
    const expandedFiles = new Set<string>();
    const rows = new Map<string, RowEntry>();
    const panels = new Map<string, PanelEntry>();
    const turnDiffRequestCache = createTurnDiffRequestCache();

    const card = el('div', CHANGED_FILES_CARD_CLASS_NAME);
    const header = el('div', CHANGED_FILES_HEADER_CLASS_NAME);
    const headerLabel = el('span', CHANGED_FILES_HEADER_LABEL_CLASS_NAME);
    const headerTotals = el('span', `inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums ${CHANGED_FILE_ROW_COUNTS_CLASS_NAME}`);
    const rowsBox = el('div', CHANGED_FILES_ROWS_CLASS_NAME);
    card.append(header, rowsBox);
    const more = el('button', CHANGED_FILES_MORE_CLASS_NAME, { type: 'button', 'data-changed-files-more': '' });
    const moreText = document.createTextNode('');
    const moreChevron = el('span', CHANGED_FILES_MORE_ICON_WRAP_CLASS_NAME);
    moreChevron.append(iconElement('arrow-up-s', 'size-3.5'));
    let expandedOverflow = false;

    const directory = (): string | undefined => options.context().directory;
    const themeVariant = (): 'light' | 'dark' => (
        options.context().assistant?.theme?.metadata.variant === 'light' ? 'light' : 'dark'
    );

    const openDiff = (file: string) => options.context().assistant?.openTurnDiff({
        directory: options.context().directory ?? null, file, sessionId: options.context().sessionId, turnId: options.inlineTurnId(),
    });

    const openFile = (file: string) => options.context().assistant?.openChangedFile(file);

    const syncToggle = (toggle: HTMLButtonElement, file: TurnChangedFile, expanded: boolean): void => {
        const label = options.context().i18n.t(expanded ? 'chat.changedFiles.actions.collapse' : 'chat.changedFiles.actions.expand', { path: file.file });
        syncAttribute(toggle, 'aria-expanded', String(expanded));
        syncAttribute(toggle, 'aria-label', label);
        syncAttribute(toggle, 'title', label);
        syncChildren(toggle, [iconElement(expanded ? 'arrow-down-s' : 'arrow-right-s', 'size-3.5')]);
    };

    const toggleFile = (file: string): void => {
        if (expandedFiles.has(file)) expandedFiles.delete(file);
        else expandedFiles.add(file);
        options.repaint();
    };

    const createToggle = (file: TurnChangedFile): HTMLButtonElement => {
        const toggle = el('button', 'flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground md:size-6', {
            type: 'button', 'data-changed-file-expand': '',
        });
        syncToggle(toggle, file, false);
        toggle.addEventListener('click', (event) => {
            event.stopPropagation();
            if (toggle.getAttribute('aria-expanded') !== 'true') dispatchRowExpand(toggle);
            toggleFile(file.file);
        });
        return toggle;
    };

    const fileIcon = (file: TurnChangedFile): SVGSVGElement => {
        const icon = document.createElementNS(SVG_NS, 'svg');
        icon.setAttribute('class', 'block flex-shrink-0 h-3.5 w-3.5 flex-shrink-0');
        icon.setAttribute('aria-hidden', 'true');
        icon.setAttribute('focusable', 'false');
        const href = getFileTypeIconHref(file.file, { themeVariant: themeVariant() });
        const use = document.createElementNS(SVG_NS, 'use');
        use.setAttribute('href', href);
        use.setAttributeNS(XLINK_NS, 'xlink:href', href);
        icon.append(use);
        return icon;
    };

    const counts = (file: TurnChangedFile): HTMLElement | null => {
        if (file.additions === undefined || file.deletions === undefined) return null;
        const node = el('span', `inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums ${CHANGED_FILE_ROW_COUNTS_CLASS_NAME}`);
        const added = el('span', 'text-[var(--status-success)]');
        added.textContent = `+${file.additions}`;
        const removed = el('span', 'text-[var(--status-error)]');
        removed.textContent = `−${file.deletions}`;
        node.append(added, ' ', removed);
        return node;
    };

    const rowContent = (file: TurnChangedFile): Node[] => {
        const name = el('span', CHANGED_FILE_ROW_NAME_CLASS_NAME, { title: file.file });
        name.textContent = getDisplayFileName(file.file);
        const countsNode = counts(file);
        return countsNode ? [fileIcon(file), name, countsNode] : [fileIcon(file), name];
    };

    const createRow = (file: TurnChangedFile, interactive: boolean, toggleColumn: boolean, expanded: boolean): RowEntry => {
        const clickable = interactive && file.inTurnDiff !== false;
        if (!clickable) {
            const node = el('span', CHANGED_FILE_ROW_CLASS_NAME, { title: file.file });
            if (toggleColumn) node.append(el('span', CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME, { 'aria-hidden': 'true' }));
            const content = el('span', CHANGED_FILE_ROW_STATIC_CLASS_NAME);
            content.append(...rowContent(file));
            node.append(content);
            return { signature: '', node };
        }
        const expandable = canExpandChangedFile(file, directory());
        const node = el('div', CHANGED_FILE_ROW_CLASS_NAME);
        let toggle: HTMLButtonElement | undefined;
        if (expandable) {
            toggle = createToggle(file);
            if (expanded) syncToggle(toggle, file, true);
            node.append(toggle);
        } else if (toggleColumn) {
            node.append(el('span', CHANGED_FILE_TOGGLE_SLOT_CLASS_NAME, { 'aria-hidden': 'true' }));
        }
        const button = el('button', CHANGED_FILE_ROW_BUTTON_CLASS_NAME, {
            type: 'button',
            title: file.file,
            'aria-label': options.context().i18n.t('chat.changedFiles.actions.openFileTitle', { path: file.file }),
        });
        button.append(...rowContent(file));
        const open = expandable ? openDiff : openFile;
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (hasTextSelectionInside(button)) return;
            open(file.file);
        });
        node.append(button);
        return { signature: '', node, toggle };
    };

    const rowFor = (file: TurnChangedFile, interactive: boolean, toggleColumn: boolean, expanded: boolean): HTMLElement => {
        const signature = [
            interactive ? '1' : '0', toggleColumn ? '1' : '0', file.inTurnDiff === false ? '0' : '1',
            file.additions, file.deletions, file.patch ? '1' : '0', directory() ?? '', themeVariant(),
            canExpandChangedFile(file, directory()) ? '1' : '0',
        ].join('|');
        const previous = rows.get(file.file);
        if (previous && previous.signature === signature) {
            if (previous.toggle) syncToggle(previous.toggle, file, expanded);
            return previous.node;
        }
        previous?.node.remove();
        const entry = createRow(file, interactive, toggleColumn, expanded);
        entry.signature = signature;
        rows.set(file.file, entry);
        return entry.node;
    };

    const panelFor = (file: TurnChangedFile): HTMLElement => {
        const existing = panels.get(file.file);
        if (existing) {
            existing.handle.update(createElement(TurnFileInlineDiff, { file, turnId: options.inlineTurnId(), requestCache: turnDiffRequestCache }));
            return existing.wrapper;
        }
        const wrapper = el('div', 'flex w-full flex-col');
        const host = islandHost();
        const handle = options.context().islands.mount(host, createElement(TurnFileInlineDiff, { file, turnId: options.inlineTurnId(), requestCache: turnDiffRequestCache }));
        options.context().islands.requestCommit?.();
        wrapper.append(host);
        panels.set(file.file, { wrapper, host, handle });
        return wrapper;
    };

    const releasePanel = (name: string): void => {
        const panel = panels.get(name);
        if (!panel) return;
        panel.handle.dispose();
        panel.wrapper.remove();
        panels.delete(name);
    };

    const totalsNodes = (totals: { added: number; removed: number }): Node[] => {
        const nodes: Node[] = [];
        if (totals.added > 0) {
            const added = el('span', 'text-[var(--status-success)]');
            added.textContent = `+${totals.added}`;
            nodes.push(added);
        }
        if (totals.added > 0 && totals.removed > 0) nodes.push(document.createTextNode(' '));
        if (totals.removed > 0) {
            const removed = el('span', 'text-[var(--status-error)]');
            removed.textContent = `−${totals.removed}`;
            nodes.push(removed);
        }
        return nodes;
    };

    const syncMore = (hiddenCount: number): void => {
        const { t } = options.context().i18n;
        const label = expandedOverflow ? t('chat.changedFiles.actions.showFewer') : t('chat.changedFiles.actions.otherFiles', { count: hiddenCount });
        syncAttribute(more, 'aria-expanded', String(expandedOverflow));
        syncAttribute(more, 'aria-label', label);
        syncAttribute(more, 'data-row-tooltip', label);
        if (expandedOverflow) {
            syncChildren(more, [moreChevron]);
            return;
        }
        moreText.textContent = `+${hiddenCount}`;
        syncChildren(more, [moreText]);
    };

    more.addEventListener('click', (event) => {
        event.stopPropagation();
        expandedOverflow = !expandedOverflow;
        options.repaint();
        if (!expandedOverflow && more.ownerDocument.activeElement === more) {
            more.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    });

    const render = (files: readonly TurnChangedFile[]): HTMLElement | null => {
        if (files.length === 0) {
            for (const name of [...panels.keys()]) releasePanel(name);
            return null;
        }
        const { t } = options.context().i18n;
        headerLabel.textContent = t(changedFilesHeaderKey(files.length), { count: files.length });
        const totals = changedFilesTotals(files);
        if (totals) {
            syncChildren(headerTotals, totalsNodes(totals));
            patchChildren(header, [headerLabel, headerTotals]);
        } else {
            patchChildren(header, [headerLabel]);
        }

        const hiddenCount = files.length - CHANGED_FILE_CHIP_LIMIT;
        const visible = expandedOverflow || hiddenCount <= 0 ? files : files.slice(0, CHANGED_FILE_CHIP_LIMIT);
        const interactive = options.canOpen();
        const toggleColumn = interactive
            && files.some((file) => file.inTurnDiff !== false && canExpandChangedFile(file, directory()));
        const children: HTMLElement[] = [];
        const open = new Set<string>();
        for (const file of visible) {
            const expanded = expandedFiles.has(file.file);
            children.push(rowFor(file, interactive, toggleColumn, expanded));
            if (!interactive || !expanded || !canExpandChangedFile(file, directory())) continue;
            open.add(file.file);
            children.push(panelFor(file));
        }
        for (const name of [...panels.keys()]) {
            if (!open.has(name)) releasePanel(name);
        }
        if (hiddenCount > 0) {
            syncMore(hiddenCount);
            children.push(more);
        } else if (more.parentNode) {
            more.remove();
        }
        const wanted = new Set<ChildNode>(children);
        for (const child of [...rowsBox.childNodes]) {
            if (!wanted.has(child)) child.remove();
        }
        for (const [file, row] of rows) {
            if (!wanted.has(row.node)) rows.delete(file);
        }
        patchChildren(rowsBox, children);
        return card;
    };

    const clear = (): void => {
        expandedOverflow = false;
        expandedFiles.clear();
        for (const name of [...panels.keys()]) releasePanel(name);
    };

    const clearRows = (): void => {
        for (const row of rows.values()) row.node.remove();
        rows.clear();
    };

    const dispose = (): void => {
        for (const name of [...panels.keys()]) releasePanel(name);
        clearRows();
    };

    return { render, clear, clearRows, dispose };
};
