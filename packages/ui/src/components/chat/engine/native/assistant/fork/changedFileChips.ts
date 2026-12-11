import { createElement } from 'react';
import type { TurnChangedFile } from '../../../../lib/turns/types';
import { dispatchRowExpand } from '../../../../lib/scroll/timelineScrollIntent';
import { canExpandChangedFile, TurnFileInlineDiff } from '../../../../message/body/fork/turnFileInlineDiff';
import { CHANGED_FILE_CHIP_LIMIT } from '../../../../message/body/changedFileChip';
import { el, iconElement, islandHost, syncAttribute, syncChildren } from '../../dom';
import type { IslandHandle } from '../../islandHub';
import type { NativeContext } from '../../types';

interface ChipEntry {
    file: TurnChangedFile;
    interactive: boolean;
    expandable: boolean;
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
    createChip: (file: TurnChangedFile, open: (file: string) => void) => HTMLElement;
    createStaticChip: (file: TurnChangedFile) => HTMLElement;
    repaint: () => void;
}

const sameChip = (a: TurnChangedFile, b: TurnChangedFile): boolean =>
    a.file === b.file && a.additions === b.additions && a.deletions === b.deletions
    && a.inTurnDiff === b.inTurnDiff;

export const createChangedFileChips = (options: ChangedFileChipsOptions) => {
    const expandedFiles = new Set<string>();
    const chips = new Map<string, ChipEntry>();
    const panels = new Map<string, PanelEntry>();

    const clickableFor = (file: TurnChangedFile): boolean =>
        options.canOpen() && file.inTurnDiff !== false;

    const expandableFor = (file: TurnChangedFile): boolean =>
        clickableFor(file) && canExpandChangedFile(file, options.context().directory);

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

    const panelFor = (file: TurnChangedFile): HTMLElement => {
        const previous = panels.get(file.file);
        if (previous) {
            previous.handle.update(createElement(TurnFileInlineDiff, { file, turnId: options.inlineTurnId() }));
            return previous.wrapper;
        }
        const wrapper = el('div', 'flex w-full basis-full flex-col');
        const host = islandHost();
        const handle = options.context().islands.mount(host, createElement(TurnFileInlineDiff, { file, turnId: options.inlineTurnId() }));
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

    const render = (files: readonly TurnChangedFile[], expanded: boolean): HTMLElement[] => {
        const shown = expanded ? files : files.slice(0, CHANGED_FILE_CHIP_LIMIT);
        const nodes = shown.map((file) => {
            const clickable = clickableFor(file);
            const expandable = clickable && canExpandChangedFile(file, options.context().directory);
            const isExpanded = expandable && expandedFiles.has(file.file);
            const previous = chips.get(file.file);
            if (previous && previous.interactive === clickable && previous.expandable === expandable && sameChip(previous.file, file)) {
                if (expandable && previous.toggle) syncToggle(previous.toggle, file, isExpanded);
                return previous.node;
            }
            previous?.node.remove();
            let node: HTMLElement;
            let toggle: HTMLButtonElement | undefined;
            if (!clickable) {
                node = options.createStaticChip(file);
            } else if (!expandable) {
                const wrapper = el('span', 'inline-flex h-8 max-w-full items-center');
                wrapper.append(options.createChip(file, openFile));
                node = wrapper;
            } else {
                const wrapper = el('span', 'inline-flex h-8 max-w-full items-center');
                toggle = createToggle(file);
                if (isExpanded) syncToggle(toggle, file, true);
                wrapper.append(toggle, options.createChip(file, openDiff));
                node = wrapper;
            }
            chips.set(file.file, { file, interactive: clickable, expandable, node, toggle });
            return node;
        });
        const visible = new Set(nodes);
        for (const [name, chip] of chips) {
            if (!visible.has(chip.node)) {
                chip.node.remove();
                chips.delete(name);
            }
        }
        return nodes;
    };

    const renderPanels = (files: readonly TurnChangedFile[]): HTMLElement[] => {
        const nodes: HTMLElement[] = [];
        const open = new Set<string>();
        for (const file of files) {
            if (!expandableFor(file) || !expandedFiles.has(file.file)) continue;
            open.add(file.file);
            nodes.push(panelFor(file));
        }
        for (const name of [...panels.keys()]) {
            if (!open.has(name)) releasePanel(name);
        }
        return nodes;
    };

    const clear = (): void => {
        expandedFiles.clear();
        for (const name of [...panels.keys()]) releasePanel(name);
    };

    const clearChips = (): void => {
        for (const chip of chips.values()) chip.node.remove();
        chips.clear();
    };

    const dispose = (): void => {
        for (const name of [...panels.keys()]) releasePanel(name);
    };

    return { render, renderPanels, clear, clearChips, dispose };
};
