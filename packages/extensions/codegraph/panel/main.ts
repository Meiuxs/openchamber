import { connectHost, type GuestProject, type HostReadyContext } from '@openchamber/sdk';
import { GUEST_UI_LOOK_CSS, applyHostReady, mountButton, mountSearchField, mountSelect, mountTabs } from '@openchamber/sdk/ui';
import { z } from 'zod';
import { drawWires, wireLayer, type Wire } from './wires';
import { PANEL_CSS } from './styles';

import { COPY, copyFor, type Copy } from './copy';
import {
  createLatestOnly, cyclesSchema, failureText, filesSchema, graphSchema, impactSchema, nodeSchema, querySchema, statusSchema,
  type Availability, type Graph, type Hit, type Impact, type PanelView, type Selected, type SymbolNode, type TestsChoice, type View,
} from './contracts';



const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing root');
root.className = 'cm';

const style = document.createElement('style');
style.textContent = `${GUEST_UI_LOOK_CSS}${PANEL_CSS}`;
document.head.append(style);


let locale: Copy = COPY.en;
let directory: string | null = null;
let projects: GuestProject[] = [];
let hits: Hit[] = [];
let selected: Selected | null = null;
let graph: Graph | null = null;
let impact: Impact | null = null;
let view: View = 'calls';
let panelView: PanelView = 'symbols';
let files: Array<{ path: string }> = [];
let cycles: string[][] = [];
let sourceLines: string[] = [];
let sourceStart = 1;
let testsChoice: TestsChoice = 'include';
type IndexState = { availability: Availability; initialized: boolean; version: string | null; nodeCount: number; fileCount: number; reason: string | null };
type StatusCacheEntry = { state: IndexState; at: number };
const STATUS_TTL_MS = 5 * 60_000;
const statusCache = new Map<string, StatusCacheEntry>();
const statusStorageKey = (dir: string) => `status:${dir}`;
const PROJECTS_STORAGE_KEY = 'projects';
const cachedStatusSchema = z.object({
  availability: z.enum(['ready', 'not-indexed', 'no-cli', 'node-unsupported']).optional(),
  version: z.string().nullable().optional(),
  initialized: z.boolean(),
  nodeCount: z.number(),
  fileCount: z.number(),
  reason: z.string().nullable(),
  at: z.number(),
});
const cachedProjectsSchema = z.array(z.object({ id: z.string(), name: z.string(), directory: z.string() }));

const saveStatus = (dir: string, state: IndexState) => {
  const entry = { state, at: Date.now() };
  statusCache.set(dir, entry);
  void host.storage.set(statusStorageKey(dir), { ...state, at: entry.at }).catch(() => {});
};

const hydrateStatus = async (dir: string): Promise<StatusCacheEntry | null> => {
  const memory = statusCache.get(dir);
  if (memory) return memory;
  try {
    const parsed = cachedStatusSchema.safeParse(await host.storage.get(statusStorageKey(dir)));
    if (!parsed.success) return null;
    const entry = {
      state: {
        availability: parsed.data.availability ?? (parsed.data.initialized ? 'ready' : 'not-indexed'),
        version: parsed.data.version ?? null,
        initialized: parsed.data.initialized,
        nodeCount: parsed.data.nodeCount,
        fileCount: parsed.data.fileCount,
        reason: parsed.data.reason,
      },
      at: parsed.data.at,
    };
    statusCache.set(dir, entry);
    return entry;
  } catch {
    return null;
  }
};

let indexState: IndexState = { availability: 'not-indexed', initialized: false, version: null, nodeCount: 0, fileCount: 0, reason: null };
let errorText: string | null = null;
let busy = false;
let statusLoading = false;
let query = '';

const head = document.createElement('div');
head.className = 'cm-head';
const title = document.createElement('h2');
title.className = 'cm-title';
const chip = document.createElement('span');
chip.className = 'cm-chip';
head.append(title, chip);

const filters = document.createElement('div');
filters.className = 'cm-filters';
const searchSlot = document.createElement('div');
searchSlot.className = 'cm-search';
filters.append(searchSlot);
const tabsSlot = document.createElement('div');
const panelTabsSlot = document.createElement('div');
const body = document.createElement('div');
body.className = 'cm-body';
root.append(head, filters, panelTabsSlot, tabsSlot, body);

const versionAtLeast = (version: string | null, minimum: string): boolean => {
  if (!version) return false;
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  const floor = minimum.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < 3; index += 1) {
    const value = parts[index] ?? 0;
    const min = floor[index] ?? 0;
    if (!Number.isInteger(value)) return false;
    if (value !== min) return value > min;
  }
  return true;
};

const cyclesSupported = () => versionAtLeast(indexState.version, '1.6.3');

const search = mountSearchField(searchSlot, {
  value: '',
  placeholder: COPY.en.search,
  onChange: (value) => {
    search.update({ value });
    query = value;
    selected = null;
    graph = null;
    impact = null;
    if (value.trim().length < 2) {
      hits = [];
      render();
      return;
    }
    void loadQuery(value.trim());
  },
});

const refresh = mountButton(head, { label: COPY.en.refresh, variant: 'ghost', size: 'xs', onClick: () => { void loadAll({ force: true }); } });

const tabs = mountTabs(tabsSlot, {
  items: [],
  activeId: view,
  onChange: (id) => {
    view = id === 'impact' ? 'impact' : 'calls';
    render();
  },
});

const panelTabs = mountTabs(panelTabsSlot, {
  items: [],
  activeId: panelView,
  onChange: (id) => {
    panelView = id === 'files' ? 'files' : id === 'cycles' ? 'cycles' : 'symbols';
    selected = null;
    graph = null;
    impact = null;
    sourceLines = [];
    render();
    if (panelView === 'files') void loadFiles();
    if (panelView === 'cycles') void loadCycles();
  },
});

const answerBody = async (path: string, params: Record<string, string>, at: string | null = directory): Promise<string | null> => {
  if (!at) return null;
  const search = new URLSearchParams({ directory: at, ...params });
  const result = await host.serviceRequest({ method: 'GET', path, query: Object.fromEntries(search) });
  return result.body;
};

const explain = (text: string | null): string | null => failureText(text, locale);

const readStatus = async (dir: string): Promise<IndexState | null> => {
  let text: string | null = null;
  try {
    text = await answerBody('/status', {}, dir);
  } catch {
    return null;
  }
  if (!text) return null;
  let parsed;
  try {
    parsed = statusSchema.safeParse(JSON.parse(text));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const initialized = parsed.data.data.initialized;
  return {
    availability: parsed.data.data.availability ?? (initialized ? 'ready' : 'not-indexed'),
    version: parsed.data.data.version ?? null,
    initialized,
    nodeCount: parsed.data.data.nodeCount ?? 0,
    fileCount: parsed.data.data.fileCount ?? 0,
    reason: parsed.data.data.reason ?? null,
  };
};

const queryRuns = createLatestOnly();

const loadQuery = async (text: string) => {
  const run = queryRuns.start();
  busy = true;
  errorText = null;
  render();
  try {
    const answer = await answerBody('/query', { search: text, limit: '20' });
    if (!queryRuns.isCurrent(run)) return;
    const parsed = answer ? querySchema.safeParse(JSON.parse(answer)) : null;
    hits = parsed?.success ? parsed.data.data : [];
    errorText = parsed?.success ? null : explain(answer);
  } catch {
    if (!queryRuns.isCurrent(run)) return;
    errorText = locale.failed;
  } finally {
    if (queryRuns.isCurrent(run)) {
      busy = false;
      render();
    }
  }
};

const loadFiles = async () => {
  busy = true;
  errorText = null;
  render();
  try {
    const params: Record<string, string> = cyclesSupported() ? { tests: testsChoice } : {};
    const answer = await answerBody('/files', params);
    const parsed = answer ? filesSchema.safeParse(JSON.parse(answer)) : null;
    files = parsed?.success ? parsed.data.data : [];
    errorText = parsed?.success ? null : explain(answer);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    render();
  }
};

const loadCycles = async () => {
  busy = true;
  errorText = null;
  render();
  try {
    const answer = await answerBody('/cycles', {});
    const parsed = answer ? cyclesSchema.safeParse(JSON.parse(answer)) : null;
    cycles = parsed?.success ? parsed.data.data.cycles : [];
    errorText = parsed?.success ? null : explain(answer);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    render();
  }
};

const loadSymbol = async (pick: Selected) => {
  selected = pick;
  graph = null;
  impact = null;
  sourceLines = [];
  busy = true;
  errorText = null;
  render();
  try {
    const [graphBody, impactBody, nodeBody] = await Promise.all([
      answerBody('/graph', { symbol: pick.name }),
      answerBody('/impact', { symbol: pick.name }),
      answerBody('/node', { symbol: pick.name, file: pick.filePath }),
    ]);
    const graphParsed = graphBody ? graphSchema.safeParse(JSON.parse(graphBody)) : null;
    const impactParsed = impactBody ? impactSchema.safeParse(JSON.parse(impactBody)) : null;
    const nodeParsed = nodeBody ? nodeSchema.safeParse(JSON.parse(nodeBody)) : null;
    graph = graphParsed?.success ? graphParsed.data.data : null;
    impact = impactParsed?.success ? impactParsed.data.data : null;
    const source = nodeParsed?.success ? nodeParsed.data.data.source : null;
    sourceLines = source ? source.split('\n') : [];
    sourceStart = nodeParsed?.success ? nodeParsed.data.data.node?.startLine ?? 1 : 1;
    errorText = graphParsed?.success ? null : explain(graphBody);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    render();
  }
};

const loadPanelView = async (state: IndexState | null) => {
  if (!state || state.availability !== 'ready') return;
  if (panelView === 'files') {
    await loadFiles();
    return;
  }
  if (panelView === 'cycles' && cyclesSupported()) {
    await loadCycles();
    return;
  }
  if (hits.length > 0 || query.trim().length >= 2) await loadQuery(query.trim());
};

const loadAll = async ({ force = false }: { force?: boolean } = {}) => {
  const target = directory;
  const memory = target ? statusCache.get(target) : undefined;
  if (memory) indexState = memory.state;
  statusLoading = !indexState.initialized;
  errorText = null;
  render();
  if (!target) {
    statusLoading = false;
    render();
    return;
  }
  try {
    if (!memory) {
      const cached = await hydrateStatus(target);
      if (target !== directory) return;
      if (cached) {
        indexState = cached.state;
        statusLoading = false;
        render();
      }
    }
    const fresh = force ? null : statusCache.get(target);
    if (fresh && Date.now() - fresh.at < STATUS_TTL_MS) {
      statusLoading = false;
      render();
      await loadPanelView(fresh.state);
      return;
    }
    const state = await readStatus(target);
    if (target !== directory) return;
    if (state) {
      indexState = state;
      saveStatus(target, state);
      errorText = null;
    } else {
      errorText = locale.slow;
    }
    await loadPanelView(state);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    statusLoading = false;
    render();
  }
};

const samePath = (left: string, right: string) => (
  left.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === right.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
);

const projectSelect = mountSelect(filters, {
  label: COPY.en.project,
  value: null,
  options: [],
  searchable: true,
  placeholder: COPY.en.project,
  onChange: (id) => { switchDirectory(id); },
});

const switchDirectory = (next: string) => {
  if (next === directory) return;
  directory = next;
  hits = [];
  selected = null;
  graph = null;
  impact = null;
  files = [];
  cycles = [];
  sourceLines = [];
  query = '';
  indexState = statusCache.get(next)?.state ?? { availability: 'not-indexed', initialized: false, version: null, nodeCount: 0, fileCount: 0, reason: null };
  search.update({ value: '' });
  render();
  void loadAll();
};

const loadProjects = async () => {
  const cached = await hydrateProjects();
  if (cached.length > 0) {
    projects = cached;
    render();
  }
  try {
    const snapshot = await host.listProjects();
    projects = snapshot.projects;
    void host.storage.set(PROJECTS_STORAGE_KEY, projects).catch(() => {});
  } catch {
    if (cached.length === 0) projects = [];
  }
  const current = directory;
  const match = current ? projects.find((project) => samePath(project.directory, current)) : undefined;
  directory = match?.directory ?? projects[0]?.directory ?? current;
  render();
  void loadAll();
};

const hydrateProjects = async (): Promise<GuestProject[]> => {
  try {
    const parsed = cachedProjectsSchema.safeParse(await host.storage.get(PROJECTS_STORAGE_KEY));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

let repaintWires: (() => void) | null = null;
window.addEventListener('resize', () => { repaintWires?.(); });


const scheduleWires = (canvas: HTMLElement, svg: SVGSVGElement, wires: Wire[]) => {
  const draw = () => { drawWires(canvas, svg, wires); };
  repaintWires = draw;
  requestAnimationFrame(draw);
};


const nodeCard = (node: SymbolNode, onPick: (() => void) | null): HTMLElement => {
  const card = document.createElement(onPick ? 'button' : 'div');
  if (card instanceof HTMLButtonElement) card.type = 'button';
  card.className = 'cm-node';
  const name = document.createElement('span');
  name.className = 'cm-node-name';
  name.textContent = node.name;
  const meta = document.createElement('span');
  meta.className = 'cm-node-meta';
  meta.textContent = `${node.kind ? `${node.kind} · ` : ''}${node.filePath}${node.startLine ? `:${node.startLine}` : ''}`;
  card.append(name, meta);
  if (onPick) card.addEventListener('click', onPick);
  return card;
};

const centerCard = (pick: Selected): HTMLElement => {
  const card = document.createElement('div');
  card.className = 'cm-node is-center';
  const name = document.createElement('span');
  name.className = 'cm-node-name';
  name.textContent = `${pick.name}${pick.signature ?? ''}`;
  const meta = document.createElement('span');
  meta.className = 'cm-node-meta';
  meta.textContent = `${pick.kind ? `${pick.kind} · ` : ''}${pick.filePath}${pick.startLine ? `:${pick.startLine}` : ''}`;
  card.append(name, meta);
  return card;
};

const column = (label: string, nodes: SymbolNode[]): HTMLElement => {
  const col = document.createElement('div');
  col.className = 'cm-col';
  const heading = document.createElement('div');
  heading.className = 'cm-col-head';
  heading.textContent = `${label} · ${nodes.length}`;
  col.append(heading);
  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    col.append(empty);
    return col;
  }
  for (const node of nodes) col.append(nodeCard(node, () => { void loadSymbol(node); }));
  return col;
};

const groupByFile = (nodes: SymbolNode[]): Array<[string, SymbolNode[]]> => {
  const groups = new Map<string, SymbolNode[]>();
  for (const node of nodes) {
    const existing = groups.get(node.filePath);
    if (existing) existing.push(node);
    else groups.set(node.filePath, [node]);
  }
  return [...groups.entries()];
};

const renderCalls = (pick: Selected) => {
  const canvas = document.createElement('div');
  canvas.className = 'cm-canvas';
  const svg = wireLayer();
  const callers = column(locale.callers, graph?.callers ?? []);
  const middle = document.createElement('div');
  middle.className = 'cm-col';
  const middleHead = document.createElement('div');
  middleHead.className = 'cm-col-head';
  middleHead.textContent = locale.focus;
  middle.append(middleHead, centerCard(pick));
  const callees = column(locale.callees, graph?.callees ?? []);
  canvas.append(svg, callers, middle, callees);
  body.append(canvas);
  const center = middle.querySelector<HTMLElement>('.cm-node');
  if (!center) return;
  const callerCards = [...callers.querySelectorAll<HTMLElement>('.cm-node')];
  const calleeCards = [...callees.querySelectorAll<HTMLElement>('.cm-node')];
  scheduleWires(canvas, svg, [
    ...callerCards.map((card) => ({ a: card, b: center, orientation: 'h' as const })),
    ...calleeCards.map((card) => ({ a: center, b: card, orientation: 'h' as const })),
  ]);
};

const renderImpact = (pick: Selected) => {
  const canvas = document.createElement('div');
  canvas.className = 'cm-canvas cm-canvas-impact';
  const svg = wireLayer();
  const middle = document.createElement('div');
  middle.className = 'cm-center-wrap';
  middle.append(centerCard(pick));
  const groupsWrap = document.createElement('div');
  groupsWrap.className = 'cm-groups';
  const affected = (impact?.affected ?? []).filter((node) => node.name !== pick.name);
  if (affected.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    groupsWrap.append(empty);
  }
  for (const [filePath, nodes] of groupByFile(affected)) {
    const group = document.createElement('div');
    group.className = 'cm-group';
    const heading = document.createElement('div');
    heading.className = 'cm-group-head';
    heading.textContent = `${filePath} · ${nodes.length}`;
    group.append(heading);
    for (const node of nodes) group.append(nodeCard(node, () => { void loadSymbol(node); }));
    groupsWrap.append(group);
  }
  canvas.append(svg, middle, groupsWrap);
  body.append(canvas);
  const center = middle.querySelector<HTMLElement>('.cm-node');
  if (!center) return;
  scheduleWires(canvas, svg, [...groupsWrap.querySelectorAll<HTMLElement>('.cm-group')].map((group) => ({ a: center, b: group, orientation: 'v' as const })));
};

const renderHits = () => {
  if (hits.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    empty.textContent = query.trim().length >= 2 ? locale.noResults : locale.pick;
    body.append(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'cm-list';
  for (const hit of hits) {
    list.append(nodeCard(hit, () => { void loadSymbol(hit); }));
  }
  body.append(list);
};

const sourceBlock = (): HTMLElement | null => {
  if (sourceLines.length === 0) return null;
  const wrap = document.createElement('div');
  wrap.className = 'cm-source-wrap';
  const heading = document.createElement('div');
  heading.className = 'cm-col-head';
  heading.textContent = locale.source;
  const pre = document.createElement('pre');
  pre.className = 'cm-source';
  sourceLines.forEach((line, index) => {
    const row = document.createElement('div');
    row.className = 'cm-source-line';
    const number = document.createElement('span');
    number.className = 'cm-source-number';
    number.textContent = String(sourceStart + index);
    const code = document.createElement('span');
    code.className = 'cm-source-code';
    code.textContent = line;
    row.append(number, code);
    pre.append(row);
  });
  wrap.append(heading, pre);
  return wrap;
};

const testsFilter = (): HTMLElement | null => {
  if (panelView !== 'files' || !cyclesSupported()) return null;
  const wrap = document.createElement('label');
  wrap.className = 'cm-tests';
  const label = document.createElement('span');
  label.className = 'cm-tests-label';
  label.textContent = locale.tests;
  const select = document.createElement('select');
  select.className = 'cm-select';
  const choices: Array<[TestsChoice, string]> = [
    ['include', locale.testsInclude],
    ['exclude', locale.testsExclude],
    ['only', locale.testsOnly],
  ];
  for (const [value, text] of choices) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    option.selected = value === testsChoice;
    select.append(option);
  }
  select.addEventListener('change', () => {
    testsChoice = select.value === 'exclude' ? 'exclude' : select.value === 'only' ? 'only' : 'include';
    void loadFiles();
  });
  wrap.append(label, select);
  return wrap;
};

const renderFiles = () => {
  const filter = testsFilter();
  if (filter) body.append(filter);
  if (files.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    body.append(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'cm-list';
  for (const file of files) {
    const row = document.createElement('div');
    row.className = 'cm-row cm-file-row';
    row.textContent = file.path;
    list.append(row);
  }
  body.append(list);
};

const renderCycles = () => {
  if (cycles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    body.append(empty);
    return;
  }
  const groups = document.createElement('div');
  groups.className = 'cm-groups';
  for (const group of cycles) {
    const card = document.createElement('div');
    card.className = 'cm-group';
    const heading = document.createElement('div');
    heading.className = 'cm-group-head';
    heading.textContent = `${group.length} ${locale.files}`;
    card.append(heading);
    for (const filePath of group) {
      const row = document.createElement('div');
      row.className = 'cm-row cm-file-row';
      row.textContent = filePath;
      card.append(row);
    }
    groups.append(card);
  }
  body.append(groups);
};

const renderSelected = () => {
  const pick = selected;
  if (!pick) return;
  const toolbar = document.createElement('div');
  toolbar.className = 'cm-toolbar';
  const back = mountButton(toolbar, {
    label: locale.back,
    variant: 'ghost',
    size: 'xs',
    onClick: () => {
      selected = null;
      graph = null;
      impact = null;
      render();
    },
  });
  back.update({ label: locale.back });
  const meta = document.createElement('span');
  meta.className = 'cm-toolbar-meta';
  meta.textContent = impact ? `${locale.tabImpact} · ${impact.nodeCount} ${locale.symbols} · ${locale.depth} ${impact.depth}` : '';
  toolbar.append(meta);
  body.append(toolbar);
  const source = sourceBlock();
  if (source) body.append(source);
  if (view === 'impact') renderImpact(pick);
  else renderCalls(pick);
};

const tabItems = () => {
  const calls = graph ? graph.callers.length + graph.callees.length : undefined;
  const affected = impact ? impact.nodeCount : undefined;
  return [
    { id: 'calls', label: locale.tabCalls, count: calls },
    { id: 'impact', label: locale.tabImpact, count: affected },
  ];
};

const render = () => {
  title.textContent = locale.title;
  search.update({ placeholder: locale.search });
  refresh.update({ label: locale.refresh });
  const noCli = indexState.availability === 'no-cli';
  const nodeUnsupported = indexState.availability === 'node-unsupported';
  filters.hidden = noCli || nodeUnsupported;
  tabsSlot.hidden = !selected;
  if (selected) tabs.update({ items: tabItems(), activeId: view });
  const showPanelTabs = indexState.availability === 'ready';
  panelTabsSlot.hidden = !showPanelTabs;
  if (showPanelTabs) {
    if (panelView === 'cycles' && !cyclesSupported()) panelView = 'symbols';
    const items = [
      { id: 'symbols', label: locale.tabSymbols },
      { id: 'files', label: locale.tabFiles },
      ...(cyclesSupported() ? [{ id: 'cycles', label: locale.tabCycles }] : []),
    ];
    panelTabs.update({ items, activeId: panelView });
  }
  const options = projects.map((project) => ({ id: project.directory, label: project.name, hint: project.directory }));
  projectSelect.update({ label: locale.project, placeholder: locale.project, options, value: directory, disabled: options.length === 0 });
  chip.textContent = indexState.initialized
    ? `${indexState.nodeCount} ${locale.symbols} · ${indexState.fileCount} ${locale.files}`
    : statusLoading ? locale.loading : '';
  body.replaceChildren();
  repaintWires = null;
  if (errorText) {
    const error = document.createElement('div');
    error.className = 'cm-error';
    error.textContent = errorText;
    body.append(error);
  }
  if (busy) {
    const loading = document.createElement('div');
    loading.className = 'cm-empty';
    loading.textContent = locale.loading;
    body.append(loading);
    return;
  }
  if (nodeUnsupported) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    const lead = document.createElement('strong');
    lead.textContent = locale.nodeUnsupported;
    const hint = document.createElement('span');
    hint.textContent = indexState.reason ? `${locale.nodeUnsupportedHint} (Node ${indexState.reason})` : locale.nodeUnsupportedHint;
    empty.append(lead, hint);
    body.append(empty);
    return;
  }
  if (noCli) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    const lead = document.createElement('strong');
    lead.textContent = locale.noCli;
    const hint = document.createElement('span');
    hint.textContent = locale.noCliHint;
    empty.append(lead, hint);
    body.append(empty);
    return;
  }
  if (!indexState.initialized) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    const lead = document.createElement('strong');
    lead.textContent = locale.noIndex;
    const hint = document.createElement('span');
    hint.textContent = locale.noIndexHint;
    empty.append(lead, hint);
    body.append(empty);
    return;
  }
  if (!selected && panelView === 'files') {
    renderFiles();
    return;
  }
  if (!selected && panelView === 'cycles' && cyclesSupported()) {
    renderCycles();
    return;
  }
  if (!selected) {
    renderHits();
    return;
  }
  renderSelected();
};

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  locale = copyFor(context.locale);
  directory = context.directory;
  render();
  void loadProjects();
});
host.onDirectory((next) => {
  const match = projects.find((project) => next !== null && samePath(project.directory, next));
  if (match) switchDirectory(match.directory);
});
render();
